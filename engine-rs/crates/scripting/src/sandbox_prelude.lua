-- Unified Lua 5.4 Digital Twin Sandbox Bootstrap.
-- Runs identically on Native (mlua lua54+vendored) and Web (Wasmoon Lua 5.4 Wasm).
-- Receives two arguments: host_api (privileged callbacks table) and use_lua_hook (boolean).

local host_api, use_lua_hook = ...

-- Capture privileged primitives BEFORE scrubbing dangerous globals from _G.
local raw_debug_sethook = (type(debug) == "table" and debug.sethook) or nil
local raw_collectgarbage = collectgarbage
local raw_load = load
local raw_pcall = pcall
local raw_xpcall = xpcall
local raw_error = error
local raw_assert = assert
local raw_type = type
local raw_tostring = tostring
local raw_tonumber = tonumber
local raw_pairs = pairs
local raw_ipairs = ipairs
local raw_next = next
local raw_select = select
local raw_setmetatable = setmetatable
local raw_getmetatable = getmetatable
local raw_rawget = rawget
local raw_rawset = rawset
local raw_rawequal = rawequal
local raw_rawlen = rawlen
local raw_pack = table.pack
local raw_unpack = table.unpack
local raw_concat = table.concat
local raw_str_byte = string.byte
local raw_str_char = string.char
local raw_str_find = string.find
local raw_str_format = string.format
local raw_str_gmatch = string.gmatch
local raw_str_gsub = string.gsub
local raw_str_len = string.len
local raw_str_lower = string.lower
local raw_str_match = string.match
local raw_str_pack = string.pack
local raw_str_packsize = string.packsize
local raw_str_rep = string.rep
local raw_str_reverse = string.reverse
local raw_str_sub = string.sub
local raw_str_unpack = string.unpack
local raw_str_upper = string.upper
local raw_math_huge = math.huge
local raw_math_type = math.type
local raw_coroutine_create = coroutine.create
local raw_coroutine_resume = coroutine.resume
local raw_coroutine_yield = coroutine.yield
local raw_coroutine_status = coroutine.status
local raw_coroutine_running = coroutine.running
local raw_coroutine_isyieldable = coroutine.isyieldable
local raw_coroutine_close = coroutine.close
local raw_version = _VERSION
local raw_math_floor = math.floor
local raw_table_insert = table.insert
local raw_table_remove = table.remove
local raw_utf8_char = (type(utf8) == "table" and utf8.char) or nil

-- Weak-keyed registry of all read-only proxy tables so `rawset` cannot bypass `__newindex`.
local frozen_tables = raw_setmetatable({}, { __mode = "k" })
-- Private weak-keyed registries for ShanHaiBi Extension property descriptors and Futures.
-- Storing metadata outside user-visible tables prevents spoofing and works seamlessly on frozen proxies.
local shb_prop_meta = raw_setmetatable({}, { __mode = "k" })
local shb_future_meta = raw_setmetatable({}, { __mode = "k" })

-- Helper: creates a read-only proxy view over a table so scripts cannot mutate shared libraries
-- or snapshot data (even via `rawset` or `setmetatable`).
local function freeze_table(src, label, extra_mt)
    local proxy = {}
    frozen_tables[proxy] = label
    local mt = {
        __index = src,
        __newindex = function()
            raw_error("sandbox: cannot mutate read-only library '" .. label .. "'", 2)
        end,
        __pairs = function()
            return raw_pairs(src)
        end,
        __len = function()
            return raw_rawlen(src)
        end,
        __metatable = false,
    }
    if raw_type(extra_mt) == "table" then
        if raw_type(extra_mt.__tostring) == "function" then
            mt.__tostring = extra_mt.__tostring
        end
        if raw_type(extra_mt.__concat) == "function" then
            mt.__concat = extra_mt.__concat
        end
    end
    raw_setmetatable(proxy, mt)
    return proxy
end

-- Callable read-only proxy wrapper for Extension descriptors (e.g. `Decimal.default(10)` & `Decimal(10)`).
local function freeze_callable_table(src, call_fn, label)
    local proxy = {}
    frozen_tables[proxy] = label
    raw_setmetatable(proxy, {
        __index = src,
        __newindex = function()
            raw_error("sandbox: cannot mutate read-only library '" .. label .. "'", 2)
        end,
        __pairs = function()
            return raw_pairs(src)
        end,
        __len = function()
            return raw_rawlen(src)
        end,
        __call = function(_, ...)
            return call_fn(...)
        end,
        __metatable = false,
    })
    return proxy
end

local function safe_rawset(tbl, key, val)
    if raw_type(tbl) == "table" and frozen_tables[tbl] ~= nil then
        raw_error("sandbox: cannot mutate read-only table '" .. frozen_tables[tbl] .. "'", 2)
    end
    return raw_rawset(tbl, key, val)
end

-- Disallow `__gc` finalizers because Lua invokes them during GC cycles outside execution hooks
-- (e.g. during OOM recovery or host orchestration).
local function safe_setmetatable(tbl, mt)
    if raw_type(tbl) == "table" and frozen_tables[tbl] ~= nil then
        raw_error("sandbox: cannot mutate read-only table '" .. frozen_tables[tbl] .. "'", 2)
    end
    if raw_type(mt) == "table" and raw_rawget(mt, "__gc") ~= nil then
        raw_error("sandbox: '__gc' finalizer metamethod is disabled", 2)
    end
    return raw_setmetatable(tbl, mt)
end

-- Policy & script registry maintained exclusively inside privileged closure upvalues.
local policy = {
    max_instructions = 200000,
    max_duration_ms = 50,
    max_memory_bytes = 16 * 1024 * 1024,
}

local ABORT_FUEL_TAG = "__DT_ABORT_FUEL__"
local ABORT_TIMEOUT_TAG = "__DT_ABORT_TIMEOUT__"
local ABORT_MEMORY_TAG = "__DT_ABORT_MEMORY__"
local lua_hook_aborted = false
local lua_hook_abort_kind = 0
local active_lua_hook = nil
local active_lua_hook_step = 1000

-- Formats an untrusted error value without ever invoking user `__tostring` or `__index`
-- metamethods (safe to call outside `run_protected` with hooks/memory limits detached).
local function safe_error_text(err)
    local t = raw_type(err)
    if t == "string" then
        return err
    end
    if t == "number" or t == "boolean" or err == nil then
        return raw_tostring(err)
    end
    if t == "userdata" then
        local ok, text = raw_pcall(raw_tostring, err)
        if ok and raw_type(text) == "string" then
            return text
        end
        return "<userdata error>"
    end
    if t == "table" then
        local msg = raw_rawget(err, "message")
        if raw_type(msg) == "string" then
            return msg
        end
        return "<table error>"
    end
    return "<" .. t .. " error>"
end

local function is_abort_error(err)
    if lua_hook_aborted then
        return true
    end
    if host_api.is_aborted ~= nil and host_api.is_aborted() then
        return true
    end
    if err == nil then
        return false
    end
    local s
    local t = raw_type(err)
    if t == "string" then
        s = err
    elseif t == "userdata" then
        local ok, text = raw_pcall(raw_tostring, err)
        if lua_hook_aborted or (host_api.is_aborted ~= nil and host_api.is_aborted()) then
            return true
        end
        if not ok or raw_type(text) ~= "string" then
            return false
        end
        s = text
    else
        return false
    end
    return s == "not enough memory"
        or raw_str_find(s, "not enough memory", 1, true) ~= nil
        or raw_str_find(s, ABORT_FUEL_TAG, 1, true) ~= nil
        or raw_str_find(s, ABORT_TIMEOUT_TAG, 1, true) ~= nil
        or raw_str_find(s, ABORT_MEMORY_TAG, 1, true) ~= nil
end

local function safe_pcall(fn, ...)
    local res = raw_pack(raw_pcall(fn, ...))
    if not res[1] and is_abort_error(res[2]) then
        raw_error(res[2], 0)
    end
    return raw_unpack(res, 1, res.n)
end

local function safe_xpcall(fn, msgh, ...)
    local wrapped_msgh = function(err)
        if is_abort_error(err) then
            return err
        end
        if raw_type(msgh) == "function" then
            local ok_m, res_m = raw_pcall(msgh, err)
            return res_m
        end
        return err
    end
    local res = raw_pack(raw_xpcall(fn, wrapped_msgh, ...))
    if not res[1] and is_abort_error(res[2]) then
        raw_error(res[2], 0)
    end
    return raw_unpack(res, 1, res.n)
end

-- Guard Lua C-level pattern engine (`lstrlib.c`) against exponential backtracking DoS where
-- Lua's instruction hook cannot fire while C code is matching.
local MAX_PATTERN_BYTES = 256
local MAX_PLAIN_SUBJECT_BYTES = 1024 * 1024
local MAX_PATTERN_SUBJECT_BYTES = 65536
local MAX_PATTERN_QUANTIFIERS = 4

local function validate_lua_pattern(subject, pattern, plain)
    local subj_str = raw_type(subject) == "string" and subject or raw_tostring(subject)
    local pat_str = raw_type(pattern) == "string" and pattern or raw_tostring(pattern)
    if plain then
        if #subj_str > MAX_PLAIN_SUBJECT_BYTES then
            raw_error("sandbox: string search subject exceeds 1 MiB limit", 3)
        end
        return
    end
    if #pat_str > MAX_PATTERN_BYTES then
        raw_error("sandbox: Lua pattern exceeds 256-byte limit", 3)
    end
    if #subj_str > MAX_PATTERN_SUBJECT_BYTES then
        raw_error("sandbox: pattern subject exceeds 64 KiB limit", 3)
    end
    local quantifiers = 0
    local in_class = false
    local i = 1
    local n = #pat_str
    while i <= n do
        local b = raw_str_byte(pat_str, i)
        if b == 37 then -- '%' escape
            i = i + 2
        elseif in_class then
            if b == 93 then -- ']'
                in_class = false
            end
            i = i + 1
        elseif b == 91 then -- '['
            in_class = true
            i = i + 1
            if i <= n and raw_str_byte(pat_str, i) == 94 then i = i + 1 end
            if i <= n and raw_str_byte(pat_str, i) == 93 then i = i + 1 end
        else
            -- '*' (42), '+' (43), '-' (45), '?' (63)
            if b == 42 or b == 43 or b == 45 or b == 63 then
                quantifiers = quantifiers + 1
                if quantifiers > MAX_PATTERN_QUANTIFIERS then
                    raw_error("sandbox: Lua pattern exceeds quantifier limit (max 4)", 3)
                end
            end
            i = i + 1
        end
    end
    if quantifiers >= 4 and #subj_str > 64 then
        raw_error("sandbox: 4-quantifier pattern subject exceeds 64-byte limit", 3)
    elseif quantifiers == 3 and #subj_str > 256 then
        raw_error("sandbox: 3-quantifier pattern subject exceeds 256-byte limit", 3)
    elseif quantifiers == 2 and #subj_str > 2048 then
        raw_error("sandbox: multi-quantifier pattern subject exceeds 2 KiB limit", 3)
    end
end

local function safe_str_find(s, pattern, init, plain)
    validate_lua_pattern(s, pattern, plain)
    return raw_str_find(s, pattern, init, plain)
end

local function safe_str_match(s, pattern, init)
    validate_lua_pattern(s, pattern, false)
    return raw_str_match(s, pattern, init)
end

local function safe_str_gmatch(s, pattern, init)
    validate_lua_pattern(s, pattern, false)
    return raw_str_gmatch(s, pattern, init)
end

local function safe_str_gsub(s, pattern, repl, n)
    validate_lua_pattern(s, pattern, false)
    return raw_str_gsub(s, pattern, repl, n)
end

local function safe_str_rep(s, n, sep)
    local subj = raw_type(s) == "string" and s or raw_tostring(s)
    local count = raw_tonumber(n)
    local sep_len = sep ~= nil and #(raw_type(sep) == "string" and sep or raw_tostring(sep)) or 0
    if count ~= nil and count > 0 then
        local cap = policy.max_memory_bytes
        if cap <= 0 or cap > 16 * 1024 * 1024 then
            cap = 16 * 1024 * 1024
        end
        local est = (#subj + sep_len) * count
        if est > cap then
            raw_error(
                ABORT_MEMORY_TAG .. ": string.rep allocation exceeds memory limit (" .. raw_tostring(cap) .. " bytes)",
                2
            )
        end
    end
    return raw_str_rep(s, n, sep)
end

-- Explicitly omit `string.dump` so scripts cannot extract bytecode of sandbox closures.
local hardened_string_src = {
    byte = raw_str_byte,
    char = raw_str_char,
    find = safe_str_find,
    format = raw_str_format,
    gmatch = safe_str_gmatch,
    gsub = safe_str_gsub,
    len = raw_str_len,
    lower = raw_str_lower,
    match = safe_str_match,
    pack = raw_str_pack,
    packsize = raw_str_packsize,
    rep = safe_str_rep,
    reverse = raw_str_reverse,
    sub = raw_str_sub,
    unpack = raw_str_unpack,
    upper = raw_str_upper,
}

local safe_math = freeze_table(math, "math")
local safe_string = freeze_table(hardened_string_src, "string")
local safe_table = freeze_table(table, "table")
local safe_utf8 = freeze_table(utf8, "utf8")

-- Point the shared string metatable to `safe_string` (removing `("").dump` and protecting
-- `s:find(...)` / `s:gsub(...)`) and lock `__metatable = false`.
do
    local str_mt = raw_getmetatable("")
    if raw_type(str_mt) == "table" then
        raw_rawset(str_mt, "__index", safe_string)
        raw_rawset(str_mt, "__metatable", false)
    end
end

-- Wrap coroutine primitives so newly created coroutines inherit the active instruction/timeout
-- hook on BOTH Native (mlua) and Web (Wasmoon), and cannot swallow fuel/timeout/OOM aborts.
local function safe_coroutine_resume(co, ...)
    if raw_type(co) ~= "thread" then
        return false, "bad argument #1 to 'resume' (thread expected)"
    end
    -- Checking status prevents resuming self (`running`) and accidentally detaching our own hook.
    if raw_coroutine_status(co) ~= "suspended" then
        return false, "cannot resume non-suspended coroutine"
    end
    local attached = false
    if use_lua_hook and raw_debug_sethook ~= nil and active_lua_hook ~= nil then
        -- Charge one hook step up front so chaining short-lived coroutines cannot evade fuel accounting.
        active_lua_hook()
        raw_debug_sethook(co, active_lua_hook, "", active_lua_hook_step)
        attached = true
    elseif host_api.attach_thread_hook ~= nil then
        host_api.attach_thread_hook(co)
        attached = true
    end
    local res = raw_pack(raw_coroutine_resume(co, ...))
    if attached then
        if use_lua_hook and raw_debug_sethook ~= nil then
            raw_pcall(raw_debug_sethook, co)
        elseif host_api.detach_thread_hook ~= nil then
            raw_pcall(host_api.detach_thread_hook, co)
        end
    end
    if not res[1] and is_abort_error(res[2]) then
        raw_error(res[2], 0)
    end
    return raw_unpack(res, 1, res.n)
end

local function safe_coroutine_wrap(fn)
    local co = raw_coroutine_create(fn)
    return function(...)
        local res = raw_pack(safe_coroutine_resume(co, ...))
        if not res[1] then
            if is_abort_error(res[2]) then
                raw_error(res[2], 0)
            end
            raw_error(res[2], 2)
        end
        return raw_unpack(res, 2, res.n)
    end
end

local function safe_coroutine_close(co)
    if raw_coroutine_close == nil then
        return true
    end
    local res = raw_pack(raw_coroutine_close(co))
    if not res[1] and is_abort_error(res[2]) then
        raw_error(res[2], 0)
    end
    return raw_unpack(res, 1, res.n)
end

local hardened_coroutine_src = {
    create = raw_coroutine_create,
    resume = safe_coroutine_resume,
    wrap = safe_coroutine_wrap,
    yield = raw_coroutine_yield,
    status = raw_coroutine_status,
    running = raw_coroutine_running,
    isyieldable = raw_coroutine_isyieldable,
    close = safe_coroutine_close,
}
local safe_coroutine = freeze_table(hardened_coroutine_src, "coroutine")

-- Strictly scrub ALL dangerous Lua globals from _G (unified across mlua & Wasmoon).
_G.io = nil
_G.os = nil
_G.package = nil
_G.debug = nil
_G.dofile = nil
_G.loadfile = nil
_G.require = nil
_G.collectgarbage = nil

local function is_finite_number(v)
    return raw_type(v) == "number" and v == v and v ~= raw_math_huge and v ~= -raw_math_huge
end

local function escape_json_string(s)
    local escaped = raw_str_gsub(s, '[%z\1-\31\\"]', function(ch)
        if ch == "\\" then return "\\\\" end
        if ch == '"' then return '\\"' end
        if ch == "\n" then return "\\n" end
        if ch == "\r" then return "\\r" end
        if ch == "\t" then return "\\t" end
        return raw_str_format("\\u%04x", raw_str_byte(ch))
    end)
    return '"' .. escaped .. '"'
end

local function encode_json_value(v, depth, max_depth)
    local limit = max_depth or 16
    local t = raw_type(v)
    if v == nil then
        return "null"
    elseif t == "boolean" then
        return v and "true" or "false"
    elseif t == "number" then
        if not is_finite_number(v) then
            return "null"
        end
        if raw_math_type(v) == "integer" then
            return raw_tostring(v)
        end
        return raw_str_format("%.12g", v)
    elseif t == "string" then
        return escape_json_string(v)
    elseif t == "table" then
        if depth >= limit then
            return '"[max-depth]"'
        end
        local pmeta = shb_prop_meta[v]
        if pmeta ~= nil then
            if pmeta.kind == "element" then
                local tid = pmeta.get_target_id ~= nil and pmeta.get_target_id() or nil
                return (tid ~= nil and tid ~= "") and escape_json_string(raw_tostring(tid)) or "null"
            elseif pmeta.get_value ~= nil then
                return encode_json_value(pmeta.get_value(), depth + 1, limit)
            end
        end
        local len = #v
        local is_array = true
        local count = 0
        for k in raw_pairs(v) do
            count = count + 1
            if raw_type(k) ~= "number" or raw_math_type(k) ~= "integer" or k < 1 or k > len then
                is_array = false
                break
            end
        end
        if is_array and count == len and len > 0 then
            local parts = {}
            for i = 1, len do
                parts[i] = encode_json_value(v[i], depth + 1, limit)
            end
            return "[" .. raw_concat(parts, ",") .. "]"
        end
        local parts = {}
        local idx = 0
        for k, val in raw_pairs(v) do
            if raw_type(k) == "string" or raw_type(k) == "number" then
                idx = idx + 1
                parts[idx] = escape_json_string(raw_tostring(k)) .. ":" .. encode_json_value(val, depth + 1, limit)
            end
        end
        return "{" .. raw_concat(parts, ",") .. "}"
    end
    return escape_json_string(raw_tostring(v))
end

local MAX_JSON_DECODE_BYTES = 2 * 1024 * 1024
local MAX_JSON_DECODE_DEPTH = 32

-- Bounded recursive-descent JSON parser (pure string byte scan; never calls `load()`).
local function decode_json(str)
    if raw_type(str) ~= "string" then
        return nil, "json.decode: expected string"
    end
    local n = #str
    if n == 0 then
        return nil, "json.decode: empty input"
    end
    if n > MAX_JSON_DECODE_BYTES then
        return nil, "json.decode: input exceeds 2 MiB limit"
    end

    local pos = 1
    local function skip_ws()
        while pos <= n do
            local b = raw_str_byte(str, pos)
            if b == 32 or b == 9 or b == 10 or b == 13 then
                pos = pos + 1
            else
                break
            end
        end
    end

    local function encode_codepoint(cp)
        if raw_utf8_char ~= nil then
            return raw_utf8_char(cp)
        end
        if cp < 128 then
            return raw_str_char(cp)
        end
        return "?"
    end

    local function parse_hex4(start_idx)
        if start_idx + 3 > n then
            return nil
        end
        local hex = raw_str_sub(str, start_idx, start_idx + 3)
        for j = 1, 4 do
            local c = raw_str_byte(hex, j)
            local ok_hex = (c >= 48 and c <= 57) or (c >= 65 and c <= 70) or (c >= 97 and c <= 102)
            if not ok_hex then
                return nil
            end
        end
        return raw_tonumber(hex, 16)
    end

    local function parse_string()
        pos = pos + 1 -- skip opening '"'
        local out = {}
        local seg_start = pos
        while pos <= n do
            local b = raw_str_byte(str, pos)
            if b == 34 then -- '"'
                if pos > seg_start then
                    out[#out + 1] = raw_str_sub(str, seg_start, pos - 1)
                end
                pos = pos + 1
                return raw_concat(out)
            elseif b == 92 then -- '\'
                if pos > seg_start then
                    out[#out + 1] = raw_str_sub(str, seg_start, pos - 1)
                end
                pos = pos + 1
                if pos > n then
                    return nil, "json.decode: unterminated escape"
                end
                local esc = raw_str_byte(str, pos)
                pos = pos + 1
                if esc == 34 then
                    out[#out + 1] = '"'
                elseif esc == 92 then
                    out[#out + 1] = "\\"
                elseif esc == 47 then
                    out[#out + 1] = "/"
                elseif esc == 98 then
                    out[#out + 1] = "\b"
                elseif esc == 102 then
                    out[#out + 1] = "\f"
                elseif esc == 110 then
                    out[#out + 1] = "\n"
                elseif esc == 114 then
                    out[#out + 1] = "\r"
                elseif esc == 116 then
                    out[#out + 1] = "\t"
                elseif esc == 117 then
                    local cp = parse_hex4(pos)
                    if cp == nil then
                        return nil, "json.decode: invalid unicode escape"
                    end
                    pos = pos + 4
                    if cp >= 0xD800 and cp <= 0xDBFF and pos + 5 <= n
                        and raw_str_byte(str, pos) == 92
                        and raw_str_byte(str, pos + 1) == 117
                    then
                        local lo = parse_hex4(pos + 2)
                        if lo ~= nil and lo >= 0xDC00 and lo <= 0xDFFF then
                            pos = pos + 6
                            cp = 0x10000 + (cp - 0xD800) * 0x400 + (lo - 0xDC00)
                        end
                    end
                    out[#out + 1] = encode_codepoint(cp)
                else
                    return nil, "json.decode: invalid escape sequence"
                end
                seg_start = pos
            elseif b < 32 then
                return nil, "json.decode: unescaped control character in string"
            else
                pos = pos + 1
            end
        end
        return nil, "json.decode: unterminated string"
    end

    local parse_value

    local function parse_number()
        local start_idx = pos
        if raw_str_byte(str, pos) == 45 then -- '-'
            pos = pos + 1
        end
        if pos > n then
            return nil, "json.decode: invalid number"
        end
        local first_digit = raw_str_byte(str, pos)
        if first_digit == 48 then -- '0'
            pos = pos + 1
            local next_b = raw_str_byte(str, pos)
            if next_b ~= nil and next_b >= 48 and next_b <= 57 then
                return nil, "json.decode: leading zero in number"
            end
        elseif first_digit ~= nil and first_digit >= 49 and first_digit <= 57 then
            while pos <= n do
                local d = raw_str_byte(str, pos)
                if d ~= nil and d >= 48 and d <= 57 then
                    pos = pos + 1
                else
                    break
                end
            end
        else
            return nil, "json.decode: invalid number"
        end
        if pos <= n and raw_str_byte(str, pos) == 46 then -- '.'
            pos = pos + 1
            if pos > n or raw_str_byte(str, pos) < 48 or raw_str_byte(str, pos) > 57 then
                return nil, "json.decode: invalid decimal fraction"
            end
            while pos <= n do
                local d = raw_str_byte(str, pos)
                if d ~= nil and d >= 48 and d <= 57 then
                    pos = pos + 1
                else
                    break
                end
            end
        end
        if pos <= n then
            local e = raw_str_byte(str, pos)
            if e == 101 or e == 69 then -- 'e' or 'E'
                pos = pos + 1
                if pos <= n then
                    local sign = raw_str_byte(str, pos)
                    if sign == 43 or sign == 45 then
                        pos = pos + 1
                    end
                end
                if pos > n or raw_str_byte(str, pos) < 48 or raw_str_byte(str, pos) > 57 then
                    return nil, "json.decode: invalid exponent"
                end
                while pos <= n do
                    local d = raw_str_byte(str, pos)
                    if d ~= nil and d >= 48 and d <= 57 then
                        pos = pos + 1
                    else
                        break
                    end
                end
            end
        end
        local num = raw_tonumber(raw_str_sub(str, start_idx, pos - 1))
        if num == nil then
            return nil, "json.decode: malformed number"
        end
        return num
    end

    local function parse_array(depth)
        if depth > MAX_JSON_DECODE_DEPTH then
            return nil, "json.decode: nesting exceeds depth limit (32)"
        end
        pos = pos + 1 -- '['
        skip_ws()
        local arr = {}
        if pos <= n and raw_str_byte(str, pos) == 93 then -- ']'
            pos = pos + 1
            return arr
        end
        local idx = 0
        while pos <= n do
            local val, err = parse_value(depth + 1)
            if err ~= nil then
                return nil, err
            end
            idx = idx + 1
            if val ~= nil then
                arr[idx] = val
            end
            skip_ws()
            if pos > n then
                return nil, "json.decode: unterminated array"
            end
            local sep = raw_str_byte(str, pos)
            if sep == 93 then -- ']'
                pos = pos + 1
                return arr
            elseif sep == 44 then -- ','
                pos = pos + 1
                skip_ws()
            else
                return nil, "json.decode: expected ',' or ']' in array"
            end
        end
        return nil, "json.decode: unterminated array"
    end

    local function parse_object(depth)
        if depth > MAX_JSON_DECODE_DEPTH then
            return nil, "json.decode: nesting exceeds depth limit (32)"
        end
        pos = pos + 1 -- '{'
        skip_ws()
        local obj = {}
        if pos <= n and raw_str_byte(str, pos) == 125 then -- '}'
            pos = pos + 1
            return obj
        end
        while pos <= n do
            if raw_str_byte(str, pos) ~= 34 then
                return nil, "json.decode: expected string key in object"
            end
            local key, kerr = parse_string()
            if kerr ~= nil then
                return nil, kerr
            end
            skip_ws()
            if pos > n or raw_str_byte(str, pos) ~= 58 then -- ':'
                return nil, "json.decode: expected ':' after object key"
            end
            pos = pos + 1
            skip_ws()
            local val, verr = parse_value(depth + 1)
            if verr ~= nil then
                return nil, verr
            end
            if val ~= nil then
                obj[key] = val
            end
            skip_ws()
            if pos > n then
                return nil, "json.decode: unterminated object"
            end
            local sep = raw_str_byte(str, pos)
            if sep == 125 then -- '}'
                pos = pos + 1
                return obj
            elseif sep == 44 then -- ','
                pos = pos + 1
                skip_ws()
            else
                return nil, "json.decode: expected ',' or '}' in object"
            end
        end
        return nil, "json.decode: unterminated object"
    end

    parse_value = function(depth)
        skip_ws()
        if pos > n then
            return nil, "json.decode: unexpected end of input"
        end
        local b = raw_str_byte(str, pos)
        if b == 34 then -- '"'
            return parse_string()
        elseif b == 123 then -- '{'
            return parse_object(depth)
        elseif b == 91 then -- '['
            return parse_array(depth)
        elseif b == 116 and raw_str_sub(str, pos, pos + 3) == "true" then
            pos = pos + 4
            return true
        elseif b == 102 and raw_str_sub(str, pos, pos + 4) == "false" then
            pos = pos + 5
            return false
        elseif b == 110 and raw_str_sub(str, pos, pos + 3) == "null" then
            pos = pos + 4
            return nil
        elseif b == 45 or (b >= 48 and b <= 57) then
            return parse_number()
        end
        return nil, "json.decode: unexpected token at byte " .. raw_tostring(pos)
    end

    local root, err = parse_value(0)
    if err ~= nil then
        return nil, err
    end
    skip_ws()
    if pos <= n then
        return nil, "json.decode: trailing content at byte " .. raw_tostring(pos)
    end
    return root, nil
end

local safe_json = freeze_table({
    encode = function(v)
        return encode_json_value(v, 0, 24)
    end,
    decode = decode_json,
    stringify = function(v)
        return encode_json_value(v, 0, 24)
    end,
    parse = decode_json,
}, "json")

local PATCH_POSITION = 1
local PATCH_ROTATION_DEG = 2
local PATCH_SCALE = 4
local PATCH_VISIBLE = 8
local PATCH_OPACITY = 16

local SEVERITY_MAP = {
    info = 0,
    warning = 1,
    warn = 1,
    critical = 2,
    error = 2,
}

local LOG_LEVEL_MAP = {
    debug = 0,
    info = 1,
    warn = 2,
    warning = 2,
    error = 3,
}

local ANIM_ACTION_MAP = {
    play = 0,
    start = 0,
    resume = 0,
    pause = 1,
    stop = 2,
    reset = 2,
    seek = 3,
    goto_frame = 3,
}

local function normalize_vec3(tbl)
    if raw_type(tbl) ~= "table" then
        return nil
    end
    local x = tbl[1] or tbl.x
    local y = tbl[2] or tbl.y
    local z = tbl[3] or tbl.z
    if is_finite_number(x) and is_finite_number(y) and is_finite_number(z) then
        return x, y, z
    end
    return nil
end

local function normalize_target_node_id(target_node_id)
    if raw_type(target_node_id) ~= "string" then
        return nil
    end
    if target_node_id == "" or target_node_id == "__scene__" or target_node_id == "__wrapper__" then
        return nil
    end
    return target_node_id
end

local function is_table_like(v)
    local t = raw_type(v)
    return t == "table" or t == "userdata"
end

local function to_float(v, fallback)
    if raw_type(v) == "number" then
        return v + 0.0
    end
    return fallback
end

local function freeze_vec3_table(v, label)
    if not is_table_like(v) then
        return nil
    end
    local x = to_float(v[1] or v.x, 0.0)
    local y = to_float(v[2] or v.y, 0.0)
    local z = to_float(v[3] or v.z, 0.0)
    return freeze_table({
        [1] = x,
        [2] = y,
        [3] = z,
        x = x,
        y = y,
        z = z,
    }, label)
end

local function freeze_node_snapshot(raw_node)
    if not is_table_like(raw_node) then
        return nil
    end
    return freeze_table({
        id = raw_node.id,
        position = freeze_vec3_table(raw_node.position, "node.position"),
        rotation = freeze_vec3_table(raw_node.rotation, "node.rotation"),
        scale = freeze_vec3_table(raw_node.scale, "node.scale"),
        visible = raw_node.visible,
        opacity = to_float(raw_node.opacity, 1.0),
    }, "node")
end

local function freeze_telemetry_sample(sample)
    if not is_table_like(sample) then
        return nil
    end
    return freeze_table({
        node_id = sample.node_id,
        metric = sample.metric,
        value = sample.value ~= nil and to_float(sample.value, nil) or nil,
        text = sample.text,
        timestamp_ms = to_float(sample.timestamp_ms, 0.0),
    }, "telemetry_sample")
end

local function freeze_event_record(ev)
    if not is_table_like(ev) then
        return nil
    end
    return freeze_table({
        target_node_id = ev.target_node_id,
        name = ev.name,
        payload = ev.payload,
    }, "event")
end

local function freeze_array(items, row_freezer, label)
    local frozen_items = {}
    if is_table_like(items) then
        local n = #items
        for i = 1, n do
            frozen_items[i] = row_freezer(items[i])
        end
    end
    return freeze_table(frozen_items, label)
end

local protected_depth = 0
local scripts = {}
local script_order = {}

local function classify_error_kind(err_msg, recorded_abort_kind)
    if recorded_abort_kind ~= nil and recorded_abort_kind ~= 0 then
        return recorded_abort_kind
    end
    local s = safe_error_text(err_msg)
    if raw_str_find(s, ABORT_FUEL_TAG, 1, true) ~= nil then
        return 2 -- InstructionLimitExceeded
    end
    if raw_str_find(s, ABORT_TIMEOUT_TAG, 1, true) ~= nil then
        return 3 -- Timeout
    end
    if s == "not enough memory"
        or raw_str_find(s, "not enough memory", 1, true) ~= nil
        or raw_str_find(s, ABORT_MEMORY_TAG, 1, true) ~= nil
    then
        return 4 -- MemoryLimitExceeded
    end
    if raw_str_find(s, "sandbox:", 1, true) ~= nil then
        return 5 -- SandboxViolation
    end
    return 1 -- Runtime
end

local function run_protected(fn, ...)
    if host_api.begin_invocation ~= nil then
        host_api.begin_invocation()
    end
    local ok, a
    local recorded_abort_kind = 0
    if use_lua_hook and raw_debug_sethook ~= nil then
        lua_hook_aborted = false
        lua_hook_abort_kind = 0
        local instructions = 0
        local max_inst = policy.max_instructions
        local deadline_ms = host_api.now_ms() + policy.max_duration_ms
        local max_mem = policy.max_memory_bytes
        local hook_step = 1000
        if max_inst > 0 and max_inst < hook_step then
            hook_step = max_inst
        end
        local hook_fn = function()
            if lua_hook_aborted then
                -- Immediately abort runaway `<close>` metamethods during stack unwinding.
                if lua_hook_abort_kind == 3 then
                    raw_error(ABORT_TIMEOUT_TAG .. ": tick duration exceeded", 0)
                elseif lua_hook_abort_kind == 4 then
                    raw_error(ABORT_MEMORY_TAG .. ": memory limit exceeded", 0)
                else
                    raw_error(ABORT_FUEL_TAG .. ": instruction budget exceeded", 0)
                end
            end
            instructions = instructions + hook_step
            if max_inst > 0 and instructions > max_inst then
                lua_hook_aborted = true
                lua_hook_abort_kind = 2
                raw_error(
                    ABORT_FUEL_TAG .. ": instruction budget exceeded (" .. raw_tostring(max_inst) .. ")",
                    0
                )
            end
            if policy.max_duration_ms > 0 and host_api.now_ms() > deadline_ms then
                lua_hook_aborted = true
                lua_hook_abort_kind = 3
                raw_error(
                    ABORT_TIMEOUT_TAG .. ": tick duration exceeded (" .. raw_tostring(policy.max_duration_ms) .. "ms)",
                    0
                )
            end
            if max_mem > 0 and raw_collectgarbage ~= nil then
                local kb = raw_collectgarbage("count")
                if kb * 1024 > max_mem then
                    lua_hook_aborted = true
                    lua_hook_abort_kind = 4
                    raw_error(
                        ABORT_MEMORY_TAG .. ": memory limit exceeded (" .. raw_tostring(max_mem) .. " bytes)",
                        0
                    )
                end
            end
        end
        active_lua_hook = hook_fn
        active_lua_hook_step = hook_step
        raw_debug_sethook(hook_fn, "", hook_step)
        protected_depth = protected_depth + 1
        ok, a = raw_pcall(fn, ...)
        protected_depth = protected_depth - 1
        raw_debug_sethook()
        active_lua_hook = nil
        recorded_abort_kind = lua_hook_abort_kind
        lua_hook_aborted = false
        lua_hook_abort_kind = 0
    else
        protected_depth = protected_depth + 1
        ok, a = raw_pcall(fn, ...)
        protected_depth = protected_depth - 1
        if host_api.get_abort_kind ~= nil then
            recorded_abort_kind = host_api.get_abort_kind() or 0
        end
    end
    if host_api.end_invocation ~= nil then
        host_api.end_invocation()
    end
    if not ok then
        local kind = classify_error_kind(a, recorded_abort_kind)
        if kind == 4 and host_api.recover_after_oom ~= nil then
            host_api.recover_after_oom()
        end
    end
    return ok, a, recorded_abort_kind
end

-- ============================================================================
-- ShanHaiBi Extension Runtime, Futures/Coroutines, Property Descriptors & RPC
-- ============================================================================

local SHB_RPC_EVENT = "__shb_rpc__"
local AWAIT_YIELD_MARKER = {}
local MAX_PENDING_RPCS = 256
local rpc_seq = 0

local function next_rpc_id(script_id)
    rpc_seq = rpc_seq + 1
    return script_id .. ":" .. raw_tostring(rpc_seq)
end

local function emit_internal_rpc(script_id, target_override, payload)
    local payload_str = raw_type(payload) == "string" and payload or encode_json_value(payload, 0, 24)
    local nid = raw_type(target_override) == "string" and target_override or ""
    host_api.emit_event(script_id, nid, SHB_RPC_EVENT, payload_str)
end

local function run_in_protection(script_id, fn, ...)
    if protected_depth > 0 then
        local ok_nested, err_nested = raw_pcall(fn, ...)
        if not ok_nested then
            if is_abort_error(err_nested) then
                raw_error(err_nested, 0)
            end
            host_api.emit_error(script_id, classify_error_kind(err_nested, 0), safe_error_text(err_nested))
        end
        return ok_nested
    end
    local ok, err, abort_kind = run_protected(fn, ...)
    if not ok then
        host_api.emit_error(script_id, classify_error_kind(err, abort_kind), safe_error_text(err))
    end
    return ok
end

local step_coroutine_with_args

local function run_entry_async(entry, fn, ...)
    if entry == nil or scripts[entry.id] == nil or raw_type(fn) ~= "function" then
        return true
    end
    local args = raw_pack(...)
    return run_in_protection(entry.id, function()
        local co = raw_coroutine_create(fn)
        entry.active_coroutines[co] = true
        step_coroutine_with_args(entry, co, args)
    end)
end

local function resume_entry_coroutine(entry, co, val, err)
    if entry == nil or scripts[entry.id] == nil or raw_type(co) ~= "thread" then
        return
    end
    if raw_coroutine_status(co) ~= "suspended" then
        entry.active_coroutines[co] = nil
        return
    end
    local args = raw_pack(val, err)
    run_in_protection(entry.id, function()
        step_coroutine_with_args(entry, co, args)
    end)
end

step_coroutine_with_args = function(entry, co, args)
    local ok, tag, target_future = safe_coroutine_resume(co, raw_unpack(args, 1, args.n))
    if not ok then
        entry.active_coroutines[co] = nil
        raw_error(tag, 0)
    end
    if raw_coroutine_status(co) == "suspended" and raw_rawequal(tag, AWAIT_YIELD_MARKER) and target_future ~= nil then
        local fmeta = shb_future_meta[target_future]
        if fmeta ~= nil then
            fmeta.attach_coroutine(co)
        else
            entry.active_coroutines[co] = nil
        end
    else
        entry.active_coroutines[co] = nil
    end
    if entry.is_inline and raw_next(entry.active_coroutines) == nil then
        scripts[entry.id] = nil
    end
end

local function bind_method(handle_ref_box, fn)
    return function(first, ...)
        if handle_ref_box.proxy ~= nil and raw_rawequal(first, handle_ref_box.proxy) then
            return fn(...)
        end
        return fn(first, ...)
    end
end

local function is_table_future(v)
    return raw_type(v) == "table" and shb_future_meta[v] ~= nil
end

local function make_future(entry_holder)
    local state = "pending"
    local resolved_val = nil
    local rejected_err = nil
    local waiters = {}
    local ref_box = { proxy = nil }

    local function dispatch_waiter(w)
        local entry = entry_holder ~= nil and entry_holder.entry or nil
        if entry == nil or scripts[entry.id] == nil then
            return
        end
        if w.kind == "co" then
            resume_entry_coroutine(entry, w.co, resolved_val, rejected_err)
        elseif w.kind == "chain" then
            local child = w.child
            local child_meta = shb_future_meta[child]
            local handled = false
            if state == "fulfilled" and raw_type(w.on_ok) == "function" then
                handled = true
                run_in_protection(entry.id, function()
                    local co = raw_coroutine_create(function(v)
                        local ok_cb, out = safe_pcall(w.on_ok, v)
                        if not ok_cb then
                            child_meta.reject(out)
                        elseif is_table_future(out) then
                            out:and_then(function(inner)
                                child_meta.resolve(inner)
                            end):catch(function(inner_err)
                                child_meta.reject(inner_err)
                            end)
                        else
                            child_meta.resolve(out)
                        end
                        if raw_type(w.on_finally) == "function" then
                            safe_pcall(w.on_finally)
                        end
                    end)
                    entry.active_coroutines[co] = true
                    step_coroutine_with_args(entry, co, raw_pack(resolved_val))
                end)
            elseif state == "rejected" and raw_type(w.on_err) == "function" then
                handled = true
                run_in_protection(entry.id, function()
                    local co = raw_coroutine_create(function(e)
                        local ok_cb, out = safe_pcall(w.on_err, e)
                        if not ok_cb then
                            child_meta.reject(out)
                        elseif is_table_future(out) then
                            out:and_then(function(inner)
                                child_meta.resolve(inner)
                            end):catch(function(inner_err)
                                child_meta.reject(inner_err)
                            end)
                        else
                            child_meta.resolve(out)
                        end
                        if raw_type(w.on_finally) == "function" then
                            safe_pcall(w.on_finally)
                        end
                    end)
                    entry.active_coroutines[co] = true
                    step_coroutine_with_args(entry, co, raw_pack(rejected_err))
                end)
            end
            if not handled then
                if raw_type(w.on_finally) == "function" then
                    run_entry_async(entry, w.on_finally)
                end
                if state == "fulfilled" then
                    child_meta.resolve(resolved_val)
                else
                    child_meta.reject(rejected_err)
                end
            end
        end
    end

    local function settle(new_state, val, err)
        if state ~= "pending" then
            return
        end
        state = new_state
        resolved_val = val
        rejected_err = err
        local pending_waiters = waiters
        waiters = {}
        for i = 1, #pending_waiters do
            dispatch_waiter(pending_waiters[i])
        end
    end

    local function chain(on_ok, on_err, on_finally)
        local child = make_future(entry_holder)
        local w = {
            kind = "chain",
            on_ok = on_ok,
            on_err = on_err,
            on_finally = on_finally,
            child = child,
        }
        if state ~= "pending" then
            dispatch_waiter(w)
        else
            waiters[#waiters + 1] = w
        end
        return child
    end

    local methods = {
        is_done = function()
            return state ~= "pending"
        end,
        status = function()
            return state
        end,
        and_then = bind_method(ref_box, function(on_ok, on_err)
            return chain(on_ok, on_err, nil)
        end),
        next = bind_method(ref_box, function(on_ok, on_err)
            return chain(on_ok, on_err, nil)
        end),
        catch = bind_method(ref_box, function(on_err)
            return chain(nil, on_err, nil)
        end),
        finally = bind_method(ref_box, function(on_finally)
            return chain(nil, nil, on_finally)
        end),
        await = bind_method(ref_box, function()
            if state == "fulfilled" then
                return resolved_val, nil
            end
            if state == "rejected" then
                return nil, rejected_err
            end
            if not raw_coroutine_isyieldable() then
                raw_error("sandbox: future:await() must be called inside an Extension callback or coroutine", 2)
            end
            return raw_coroutine_yield(AWAIT_YIELD_MARKER, ref_box.proxy)
        end),
    }

    local proxy = freeze_table(methods, "Future")
    ref_box.proxy = proxy
    shb_future_meta[proxy] = {
        resolve = function(v)
            settle("fulfilled", v, nil)
        end,
        reject = function(e)
            settle("rejected", nil, e ~= nil and raw_tostring(e) or "async error")
        end,
        attach_coroutine = function(co)
            local w = { kind = "co", co = co }
            if state ~= "pending" then
                dispatch_waiter(w)
            else
                waiters[#waiters + 1] = w
            end
        end,
    }
    return proxy
end

local function append_path_segments_recursive(out, input, depth)
    if input == nil or depth > 8 then
        return
    end
    local t = raw_type(input)
    if t == "string" then
        local trimmed = raw_str_match(input, "^%s*(.-)%s*$") or ""
        if trimmed == "" then
            return
        end
        local start = 1
        while start <= #trimmed do
            local dot = raw_str_find(trimmed, ".", start, true)
            if dot == nil then
                local part = raw_str_sub(trimmed, start)
                if #part > 0 then
                    out[#out + 1] = part
                end
                break
            else
                if dot > start then
                    out[#out + 1] = raw_str_sub(trimmed, start, dot - 1)
                end
                start = dot + 1
            end
        end
    elseif t == "number" then
        local s = raw_tostring(input)
        if #s > 0 then
            out[#out + 1] = s
        end
    elseif t == "table" then
        for i = 1, #input do
            local v = input[i]
            if v ~= nil then
                if raw_type(v) == "table" then
                    append_path_segments_recursive(out, v, depth + 1)
                else
                    local s = raw_tostring(v)
                    if #s > 0 then
                        out[#out + 1] = s
                    end
                end
            end
        end
    end
end

local function normalize_path_segments(path_input, extra1, ...)
    if path_input == nil then
        return {}
    end
    if extra1 ~= nil then
        local segs = {}
        local first_t = raw_type(path_input)
        if first_t == "string" or first_t == "number" then
            local s = raw_tostring(path_input)
            if #s > 0 then
                segs[#segs + 1] = s
            end
        else
            append_path_segments_recursive(segs, path_input, 0)
        end
        local rest = raw_pack(extra1, ...)
        for i = 1, rest.n do
            local item = rest[i]
            if item ~= nil then
                local it = raw_type(item)
                if it == "table" then
                    append_path_segments_recursive(segs, item, 0)
                else
                    local s = raw_tostring(item)
                    if #s > 0 then
                        segs[#segs + 1] = s
                    end
                end
            end
        end
        return segs
    end
    local out = {}
    append_path_segments_recursive(out, path_input, 0)
    return out
end

local function paths_equal(a, b)
    if a == nil or b == nil then
        return false
    end
    local pa = normalize_path_segments(a)
    local pb = normalize_path_segments(b)
    if #pa ~= #pb then
        return false
    end
    for i = 1, #pa do
        if pa[i] ~= pb[i] then
            return false
        end
    end
    return true
end

local function paths_overlap(watched, changed)
    if #watched == 0 or #changed == 0 then
        return true
    end
    local min_len = #watched < #changed and #watched or #changed
    for i = 1, min_len do
        if watched[i] ~= changed[i] then
            return false
        end
    end
    return true
end

local function deep_copy_value(val, depth)
    local d = depth or 0
    if d >= 24 then
        return val
    end
    local t = raw_type(val)
    if t ~= "table" then
        return val
    end
    local copy = {}
    for k, v in raw_pairs(val) do
        copy[k] = deep_copy_value(v, d + 1)
    end
    return copy
end

local function read_nested_option(opts_tbl, segs)
    if raw_type(opts_tbl) ~= "table" then
        return nil
    end
    if #segs == 0 then
        return deep_copy_value(opts_tbl, 0)
    end
    local cur = opts_tbl
    for i = 1, #segs do
        if raw_type(cur) ~= "table" then
            return nil
        end
        local key = segs[i]
        local nxt = raw_rawget(cur, key)
        if nxt == nil then
            local num_k = raw_tonumber(key)
            if num_k ~= nil and raw_math_type(num_k) == "integer" and num_k >= 0 then
                nxt = raw_rawget(cur, num_k + 1)
            end
        end
        cur = nxt
        if cur == nil then
            return nil
        end
    end
    return deep_copy_value(cur, 0)
end

local function is_array_table(tbl)
    if raw_type(tbl) ~= "table" then
        return false
    end
    local len = #tbl
    if len == 0 then
        return raw_next(tbl) == nil
    end
    local count = 0
    for k in raw_pairs(tbl) do
        count = count + 1
        if raw_type(k) ~= "number" or raw_math_type(k) ~= "integer" or k < 1 or k > len then
            return false
        end
    end
    return count == len
end

local function resolve_write_key(cur, key)
    if raw_rawget(cur, key) ~= nil then
        return key
    end
    local num_k = raw_tonumber(key)
    if num_k ~= nil and raw_math_type(num_k) == "integer" and num_k >= 0 then
        local lua_idx = num_k + 1
        if raw_rawget(cur, lua_idx) ~= nil or (is_array_table(cur) and raw_rawlen(cur) > 0) then
            return lua_idx
        end
    end
    return key
end

local function write_nested_option(opts_tbl, segs, value)
    if raw_type(opts_tbl) ~= "table" or #segs == 0 then
        return
    end
    local cur = opts_tbl
    for i = 1, #segs - 1 do
        local key = resolve_write_key(cur, segs[i])
        if raw_type(raw_rawget(cur, key)) ~= "table" then
            raw_rawset(cur, key, {})
        end
        cur = raw_rawget(cur, key)
    end
    local leaf_key = resolve_write_key(cur, segs[#segs])
    raw_rawset(cur, leaf_key, deep_copy_value(value, 0))
end

local function send_script_rpc(entry, target_id, op, extra_fields, transform)
    local holder = { entry = entry }
    local future = make_future(holder)
    if entry == nil or scripts[entry.id] == nil then
        shb_future_meta[future].reject("sandbox: script is not loaded")
        return future
    end
    if entry.pending_rpc_count >= MAX_PENDING_RPCS then
        shb_future_meta[future].reject("sandbox: too many pending async requests (max 256)")
        return future
    end
    local rpc_id = next_rpc_id(entry.id)
    entry.pending_rpcs[rpc_id] = {
        future = future,
        transform = transform,
    }
    entry.pending_rpc_count = entry.pending_rpc_count + 1
    local payload = {
        rpcId = rpc_id,
        op = op,
        targetId = target_id,
    }
    if raw_type(extra_fields) == "table" then
        for k, v in raw_pairs(extra_fields) do
            payload[k] = v
        end
    end
    emit_internal_rpc(entry.id, target_id, payload)
    return future
end

local function send_fire_and_forget_rpc(entry, target_id, op, extra_fields)
    if entry == nil or scripts[entry.id] == nil then
        return
    end
    local payload = {
        op = op,
        targetId = target_id,
    }
    if raw_type(extra_fields) == "table" then
        for k, v in raw_pairs(extra_fields) do
            payload[k] = v
        end
    end
    emit_internal_rpc(entry.id, target_id, payload)
end

local function format_shb_concat_part(x)
    if raw_type(x) == "table" then
        local m = shb_prop_meta[x]
        if m ~= nil then
            if m.kind == "element" then
                local tid = m.get_target_id ~= nil and m.get_target_id() or ""
                local nm = x.name
                return (nm ~= nil and nm ~= "") and raw_tostring(nm) or raw_tostring(tid or "")
            end
            if m.kind == "file" then
                local nm = x.name
                local pth = x.path
                return (nm ~= nil and nm ~= "") and raw_tostring(nm) or raw_tostring(pth or "")
            end
            if m.get_value ~= nil then
                local v = m.get_value()
                if raw_type(v) == "table" then
                    return encode_json_value(v, 0, 8)
                end
                return raw_tostring(v ~= nil and v or "")
            end
        end
    end
    return raw_tostring(x)
end

local function concat_shb_values(a, b)
    return format_shb_concat_part(a) .. format_shb_concat_part(b)
end

local make_element_handle
local make_mounted_instance_handle
local make_extension_public_proxy

make_mounted_instance_handle = function(entry_holder, get_target_id)
    local ref_box = { proxy = nil }
    local cached_option = nil

    local function call_echarts(method, args_list)
        local entry = entry_holder.entry
        local tid = get_target_id()
        if entry == nil or tid == nil or tid == "" then
            return
        end
        send_fire_and_forget_rpc(entry, tid, "echartsCall", {
            method = method,
            args = args_list or {},
        })
    end

    local set_option_impl = bind_method(ref_box, function(option, not_merge, lazy_update)
        cached_option = deep_copy_value(option, 0)
        local args = { option }
        if not_merge ~= nil then
            args[2] = not_merge == true
            if lazy_update ~= nil then
                args[3] = lazy_update == true
            end
        end
        call_echarts("setOption", args)
    end)

    local get_option_impl = bind_method(ref_box, function()
        return deep_copy_value(cached_option, 0)
    end)

    local clear_impl = bind_method(ref_box, function()
        cached_option = nil
        call_echarts("clear", {})
    end)

    local resize_impl = bind_method(ref_box, function(opts)
        call_echarts("resize", opts ~= nil and { opts } or {})
    end)

    local dispatch_action_impl = bind_method(ref_box, function(payload)
        call_echarts("dispatchAction", { payload })
    end)

    local show_loading_impl = bind_method(ref_box, function(kind, cfg)
        call_echarts("showLoading", { kind or "default", cfg })
    end)

    local hide_loading_impl = bind_method(ref_box, function()
        call_echarts("hideLoading", {})
    end)

    local src = {
        set_option = set_option_impl,
        setOption = set_option_impl,
        get_option = get_option_impl,
        getOption = get_option_impl,
        clear = clear_impl,
        resize = resize_impl,
        dispatch_action = dispatch_action_impl,
        dispatchAction = dispatch_action_impl,
        show_loading = show_loading_impl,
        showLoading = show_loading_impl,
        hide_loading = hide_loading_impl,
        hideLoading = hide_loading_impl,
    }
    local proxy = freeze_table(src, "MountedInstance")
    ref_box.proxy = proxy
    return proxy
end

make_extension_public_proxy = function(target_entry)
    local ext = target_entry.ext_instance
    if raw_type(ext) ~= "table" then
        return nil
    end
    local ref_box = { proxy = nil }
    local src = {
        __shb_ext_proxy = true,
    }
    local blocked_keys = {
        env = true,
        ctx = true,
        element = true,
        project = true,
        iframe = true,
        created = true,
        mounted = true,
        ready = true,
        update = true,
        destroy = true,
        on_enable = true,
        on_disable = true,
        onEnable = true,
        onDisable = true,
        on_property_changed = true,
        onPropertyChanged = true,
    }
    raw_setmetatable(src, {
        __index = function(_, key)
            if raw_type(key) ~= "string" then
                return nil
            end
            local prefix = raw_str_sub(key, 1, 1)
            if prefix == "_" or prefix == "#" or blocked_keys[key] then
                return nil
            end
            local v = raw_rawget(ext, key)
            if v == nil then
                local getter = raw_rawget(ext, "get_" .. key)
                if raw_type(getter) == "function" then
                    v = getter(ext)
                end
            end
            if raw_type(v) == "function" then
                return bind_method(ref_box, function(...)
                    return v(ext, ...)
                end)
            end
            if raw_type(v) == "table" then
                local pmeta = shb_prop_meta[v]
                if pmeta ~= nil and pmeta.get_value ~= nil then
                    return deep_copy_value(pmeta.get_value(), 0)
                end
                return deep_copy_value(v, 0)
            end
            return v
        end,
    })
    local proxy = freeze_table(src, "ExtensionInstance")
    ref_box.proxy = proxy
    return proxy
end

make_element_handle = function(entry_holder, initial_target_id, opts)
    local binding = { target_id = (raw_type(initial_target_id) == "string" and initial_target_id ~= "") and initial_target_id or nil }
    local ref_box = { proxy = nil }

    local function get_tid()
        local tid = binding.target_id
        if raw_type(tid) == "string" and tid ~= "" then
            return tid
        end
        return nil
    end

    local function get_node_info()
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then
            return nil
        end
        return entry.scene_nodes[tid]
    end

    local is_empty_fn = bind_method(ref_box, function()
        local tid = get_tid()
        return tid == nil or tid == ""
    end)

    local when_mounted_fn = bind_method(ref_box, function(cb)
        local future = make_future(entry_holder)
        local fmeta = shb_future_meta[future]
        local entry = entry_holder.entry
        if entry ~= nil and entry.lifecycle_phase >= 2 then
            if raw_type(cb) == "function" then
                run_entry_async(entry, cb, ref_box.proxy)
            end
            fmeta.resolve(ref_box.proxy)
        elseif entry ~= nil then
            entry.when_mounted_queue[#entry.when_mounted_queue + 1] = function()
                if raw_type(cb) == "function" then
                    run_entry_async(entry, cb, ref_box.proxy)
                end
                fmeta.resolve(ref_box.proxy)
            end
        else
            fmeta.reject("sandbox: element is detached")
        end
        return future
    end)

    local get_option_fn = bind_method(ref_box, function(path, ...)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then
            return nil
        end
        local segs = normalize_path_segments(path, ...)
        if #segs > 0 then
            local watched = entry.watched_paths[tid]
            if watched == nil then
                watched = {}
                entry.watched_paths[tid] = watched
            end
            local found = false
            for i = 1, #watched do
                if paths_equal(watched[i], segs) then
                    found = true
                    break
                end
            end
            if not found then
                watched[#watched + 1] = segs
                send_fire_and_forget_rpc(entry, tid, "watchOption", { path = segs })
            end
        end
        local node = entry.scene_nodes[tid]
        if node == nil then
            return nil
        end
        return read_nested_option(node.options, segs)
    end)

    local set_option_fn = bind_method(ref_box, function(path_or_patch, val)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then
            return false
        end
        local node = entry.scene_nodes[tid]
        if val == nil and raw_type(path_or_patch) == "table" and not is_array_table(path_or_patch) then
            for k, v in raw_pairs(path_or_patch) do
                if k == "basic" and raw_type(v) == "table" then
                    for bk, bv in raw_pairs(v) do
                        local bkey = raw_tostring(bk)
                        if node ~= nil then
                            write_nested_option(node.options, { "basic", bkey }, bv)
                        end
                        send_fire_and_forget_rpc(entry, tid, "setOption", {
                            path = { "basic", bkey },
                            value = bv,
                        })
                    end
                else
                    if node ~= nil then
                        write_nested_option(node.options, { raw_tostring(k) }, v)
                    end
                    send_fire_and_forget_rpc(entry, tid, "setOption", {
                        path = { raw_tostring(k) },
                        value = v,
                    })
                end
            end
            return true
        end
        local segs = normalize_path_segments(path_or_patch)
        if node ~= nil and #segs > 0 then
            write_nested_option(node.options, segs, val)
        end
        send_fire_and_forget_rpc(entry, tid, "setOption", {
            path = segs,
            value = val,
        })
        return true
    end)

    local get_full_data_fn = bind_method(ref_box, function()
        local node = get_node_info()
        if node == nil then
            return nil
        end
        return deep_copy_value(node.full_data, 0)
    end)

    local function dispatch_read_data(segs, cb, ropts)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then
            local f = make_future(entry_holder)
            shb_future_meta[f].resolve({})
            if raw_type(cb) == "function" and entry ~= nil then
                run_entry_async(entry, cb, {})
            end
            return f
        end
        local clean_opts = {}
        if raw_type(ropts) == "table" then
            if raw_type(ropts.dataFormat) == "string" then
                clean_opts.dataFormat = ropts.dataFormat
            end
            if ropts.callbackOnDataChanged == true then
                clean_opts.callbackOnDataChanged = true
            end
        end
        if clean_opts.callbackOnDataChanged and raw_type(cb) == "function" then
            entry.data_changed_subs[#entry.data_changed_subs + 1] = {
                target_id = tid,
                path = segs,
                opts = clean_opts,
                cb = cb,
            }
        end
        local future = send_script_rpc(entry, tid, "readData", {
            path = segs,
            options = clean_opts,
        })
        if raw_type(cb) == "function" then
            future:and_then(function(data)
                cb(data)
            end)
        end
        return future
    end

    local read_data_fn = bind_method(ref_box, function(arg1, arg2, arg3)
        local segs = {}
        local cb = nil
        local ropts = nil
        if raw_type(arg1) == "function" then
            cb = arg1
            ropts = arg2
        elseif raw_type(arg1) == "table" and not is_array_table(arg1)
            and (raw_rawget(arg1, "dataFormat") ~= nil or raw_rawget(arg1, "callbackOnDataChanged") ~= nil)
        then
            ropts = arg1
            if raw_type(arg2) == "function" then
                cb = arg2
            end
        else
            segs = normalize_path_segments(arg1)
            if raw_type(arg2) == "function" then
                cb = arg2
                ropts = arg3
            else
                ropts = arg2
            end
        end
        return dispatch_read_data(segs, cb, ropts)
    end)

    local read_data_async_fn = bind_method(ref_box, function(arg1, arg2)
        local segs = {}
        local ropts = nil
        if raw_type(arg1) == "table" and not is_array_table(arg1)
            and (raw_rawget(arg1, "dataFormat") ~= nil or raw_rawget(arg1, "callbackOnDataChanged") ~= nil)
        then
            ropts = arg1
        else
            segs = normalize_path_segments(arg1)
            ropts = arg2
        end
        return dispatch_read_data(segs, nil, ropts)
    end)

    local apply_linkage_fn = bind_method(ref_box, function(filter)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then return end
        send_fire_and_forget_rpc(entry, tid, "applyLinkage", { filter = filter })
    end)

    local withdraw_linkage_fn = bind_method(ref_box, function(names)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then return end
        send_fire_and_forget_rpc(entry, tid, "withdrawLinkage", { names = names })
    end)

    local apply_selection_fn = bind_method(ref_box, function(selection)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then return end
        send_fire_and_forget_rpc(entry, tid, "applySelection", { selection = selection })
    end)

    local withdraw_selection_fn = bind_method(ref_box, function()
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then return end
        send_fire_and_forget_rpc(entry, tid, "withdrawSelection", {})
    end)

    local remove_event_listener_fn = bind_method(ref_box, function(event_name, cb)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil or raw_type(event_name) ~= "string" then
            return
        end
        local by_node = entry.element_listeners[tid]
        if by_node == nil or by_node[event_name] == nil then
            return
        end
        if cb == nil then
            by_node[event_name] = {}
            return
        end
        local list = by_node[event_name]
        for i = #list, 1, -1 do
            if raw_rawequal(list[i], cb) then
                raw_table_remove(list, i)
            end
        end
    end)

    local add_event_listener_fn = bind_method(ref_box, function(event_name, cb)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil or raw_type(event_name) ~= "string" or raw_type(cb) ~= "function" then
            return function() end
        end
        local by_node = entry.element_listeners[tid]
        if by_node == nil then
            by_node = {}
            entry.element_listeners[tid] = by_node
        end
        local list = by_node[event_name]
        if list == nil then
            list = {}
            by_node[event_name] = list
            send_fire_and_forget_rpc(entry, tid, "subscribeEvent", { eventName = event_name })
        end
        list[#list + 1] = cb
        return function()
            remove_event_listener_fn(ref_box.proxy, event_name, cb)
        end
    end)

    local emit_fn = bind_method(ref_box, function(event_name, payload)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil or raw_type(event_name) ~= "string" or event_name == "" then
            return
        end
        if raw_str_sub(event_name, 1, 6) == "__shb_" then
            raw_error("sandbox: event name prefix '__shb_' is reserved", 2)
        end
        send_fire_and_forget_rpc(entry, tid, "emitEvent", {
            eventName = event_name,
            payload = payload,
        })
    end)

    local get_children_fn = bind_method(ref_box, function()
        local node = get_node_info()
        if node == nil or raw_type(node.child_ids) ~= "table" then
            return {}
        end
        local out = {}
        for i = 1, #node.child_ids do
            out[#out + 1] = make_element_handle(entry_holder, node.child_ids[i])
        end
        return out
    end)

    local get_parent_fn = bind_method(ref_box, function()
        local node = get_node_info()
        local pid = node ~= nil and node.parent_id or ""
        return make_element_handle(entry_holder, pid)
    end)

    local get_mounted_instance_fn = bind_method(ref_box, function()
        return make_mounted_instance_handle(entry_holder, get_tid)
    end)

    local get_extension_instances_fn = bind_method(ref_box, function(filter_name)
        local tid = get_tid()
        local out = {}
        if tid == nil then
            return out
        end
        for i = 1, #script_order do
            local candidate = scripts[script_order[i]]
            if candidate ~= nil
                and candidate.is_extension
                and candidate.ext_enabled ~= false
                and candidate.target_node_id == tid
                and (filter_name == nil or candidate.name == filter_name or candidate.id == filter_name)
            then
                local wrapped = make_extension_public_proxy(candidate)
                if wrapped ~= nil then
                    out[#out + 1] = wrapped
                end
            end
        end
        return out
    end)

    local get_extension_instance_fn = bind_method(ref_box, function(idx_or_name)
        local all = get_extension_instances_fn(ref_box.proxy, raw_type(idx_or_name) == "string" and idx_or_name or nil)
        if raw_type(idx_or_name) == "number" then
            local idx = idx_or_name == 0 and 1 or idx_or_name
            return all[idx]
        end
        return all[1]
    end)

    local clone_fn = bind_method(ref_box, function(new_name)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then
            local f = make_future(entry_holder)
            shb_future_meta[f].reject("sandbox: cannot clone empty element")
            return f
        end
        return send_script_rpc(entry, tid, "cloneElement", {
            name = raw_type(new_name) == "string" and new_name or nil,
        }, function(result)
            local cloned_id = raw_type(result) == "table" and result.id or result
            if raw_type(result) == "table" and raw_type(result.node) == "table" then
                cloned_id = result.id or result.node.id
                if entry.scene_nodes ~= nil and raw_type(cloned_id) == "string" and cloned_id ~= "" then
                    entry.scene_nodes[cloned_id] = {
                        id = cloned_id,
                        key = result.node.key or cloned_id,
                        name = result.node.name or cloned_id,
                        type = result.node.type or "3d_node",
                        visible = result.node.visible ~= false,
                        parent_id = result.node.parentId or "",
                        child_ids = result.node.childIds or {},
                        options = result.node.options or {},
                        full_data = result.node.fullData,
                    }
                end
            end
            return make_element_handle(entry_holder, raw_type(cloned_id) == "string" and cloned_id or "")
        end)
    end)

    local remove_fn = bind_method(ref_box, function()
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then
            local f = make_future(entry_holder)
            shb_future_meta[f].resolve(false)
            return f
        end
        if entry.scene_nodes ~= nil then
            entry.scene_nodes[tid] = nil
        end
        return send_script_rpc(entry, tid, "removeElement", {})
    end)

    local set_basic_prop_fn = bind_method(ref_box, function(key, val)
        if raw_type(key) ~= "string" and raw_type(key) ~= "number" then
            return false
        end
        return set_option_fn({ "basic", raw_tostring(key) }, val)
    end)

    local map2d_drill_to_fn = bind_method(ref_box, function(adcode, name)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil or raw_type(adcode) ~= "string" then
            return false
        end
        send_fire_and_forget_rpc(entry, tid, "map2dDrillTo", {
            adcode = adcode,
            name = raw_type(name) == "string" and name or "",
        })
        return true
    end)

    local map2d_drill_up_fn = bind_method(ref_box, function()
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then
            return false
        end
        send_fire_and_forget_rpc(entry, tid, "map2dDrillUp", {})
        return true
    end)

    local map2d_fly_to_fn = bind_method(ref_box, function(lon, lat, zoom, duration_ms)
        local entry = entry_holder.entry
        local tid = get_tid()
        if entry == nil or tid == nil then
            return false
        end
        if not is_finite_number(lon) or not is_finite_number(lat) then
            return false
        end
        local z = is_finite_number(zoom) and zoom or 6
        local dur = is_finite_number(duration_ms) and duration_ms or 500
        send_fire_and_forget_rpc(entry, tid, "map2dFlyTo", {
            lon = lon,
            lat = lat,
            zoom = z,
            durationMs = dur,
        })
        return true
    end)

    local src = {
        options = raw_type(opts) == "table" and opts or {},
        is_empty = is_empty_fn,
        isEmpty = is_empty_fn,
        when_mounted = when_mounted_fn,
        whenMounted = when_mounted_fn,
        get_option = get_option_fn,
        getOption = get_option_fn,
        set_option = set_option_fn,
        setOption = set_option_fn,
        set_basic_prop = set_basic_prop_fn,
        setBasicProp = set_basic_prop_fn,
        get_full_data = get_full_data_fn,
        getFullData = get_full_data_fn,
        read_data = read_data_fn,
        readData = read_data_fn,
        read_data_async = read_data_async_fn,
        readDataAsync = read_data_async_fn,
        apply_linkage = apply_linkage_fn,
        applyLinkage = apply_linkage_fn,
        withdraw_linkage = withdraw_linkage_fn,
        withdrawLinkage = withdraw_linkage_fn,
        apply_selection = apply_selection_fn,
        applySelection = apply_selection_fn,
        withdraw_selection = withdraw_selection_fn,
        withdrawSelection = withdraw_selection_fn,
        add_event_listener = add_event_listener_fn,
        addEventListener = add_event_listener_fn,
        remove_event_listener = remove_event_listener_fn,
        removeEventListener = remove_event_listener_fn,
        emit = emit_fn,
        get_children = get_children_fn,
        getChildren = get_children_fn,
        get_parent = get_parent_fn,
        getParent = get_parent_fn,
        get_mounted_instance = get_mounted_instance_fn,
        getMountedInstance = get_mounted_instance_fn,
        get_extension_instances = get_extension_instances_fn,
        getExtensionInstances = get_extension_instances_fn,
        get_extension_instance = get_extension_instance_fn,
        getExtensionInstance = get_extension_instance_fn,
        clone = clone_fn,
        remove = remove_fn,
        drill_to = map2d_drill_to_fn,
        drillTo = map2d_drill_to_fn,
        drill_up = map2d_drill_up_fn,
        drillUp = map2d_drill_up_fn,
        fly_to = map2d_fly_to_fn,
        flyTo = map2d_fly_to_fn,
    }
    raw_setmetatable(src, {
        __index = function(_, key)
            local tid = get_tid()
            local node = get_node_info()
            if key == "id" or key == "target_layer_id" or key == "targetLayerId" then
                return tid or ""
            elseif key == "key" then
                return (node ~= nil and node.key) or tid or ""
            elseif key == "name" then
                return (node ~= nil and node.name) or ""
            elseif key == "type" then
                return (node ~= nil and node.type) or ""
            elseif key == "visible" then
                return node == nil or node.visible ~= false
            elseif key == "value" then
                return tid
            end
            return nil
        end,
    })

    local proxy = freeze_table(src, "Element", {
        __tostring = function()
            local node = get_node_info()
            local nm = node ~= nil and node.name or ""
            if nm ~= "" then
                return raw_tostring(nm)
            end
            return raw_tostring(get_tid() or "")
        end,
        __concat = concat_shb_values,
    })
    ref_box.proxy = proxy
    shb_prop_meta[proxy] = {
        kind = "element",
        is_wrapper = false,
        get_target_id = get_tid,
        get_value = get_tid,
        set_target_id = function(new_id)
            binding.target_id = (raw_type(new_id) == "string" and new_id ~= "") and new_id or nil
        end,
    }
    return proxy
end

local function make_element_array_wrapper(entry_holder, initial_ids, opts)
    local items = {}
    local ref_box = { proxy = nil }
    local function rebuild(ids)
        for i = #items, 1, -1 do
            items[i] = nil
        end
        if raw_type(ids) == "table" then
            for i = 1, #ids do
                local id = raw_type(ids[i]) == "table" and ids[i].id or ids[i]
                if raw_type(id) == "string" and id ~= "" then
                    items[#items + 1] = make_element_handle(entry_holder, id)
                end
            end
        end
    end
    rebuild(initial_ids)

    local count_fn = bind_method(ref_box, function() return #items end)
    local get_fn = bind_method(ref_box, function(i) return items[i] end)
    local is_empty_fn = bind_method(ref_box, function() return #items == 0 end)

    local proxy = {}
    frozen_tables[proxy] = "ElementArray"
    raw_setmetatable(proxy, {
        __index = function(_, k)
            if raw_type(k) == "number" then
                return items[k]
            end
            if k == "count" then return count_fn end
            if k == "get" then return get_fn end
            if k == "is_empty" or k == "isEmpty" then return is_empty_fn end
            if k == "options" then return opts end
            return nil
        end,
        __len = function() return #items end,
        __pairs = function() return raw_pairs(items) end,
        __newindex = function()
            raw_error("sandbox: cannot mutate read-only ElementArray", 2)
        end,
        __metatable = false,
    })
    ref_box.proxy = proxy
    shb_prop_meta[proxy] = {
        kind = "elementArray",
        is_wrapper = false,
        set_target_ids = rebuild,
        get_value = function()
            local out = {}
            for i = 1, #items do
                out[i] = items[i].id
            end
            return out
        end,
    }
    return proxy
end

local function make_decimal_wrapper(default_val, opts)
    local ref_box = { proxy = nil }
    local wrapper = {
        value = raw_tonumber(default_val) or 0,
        options = raw_type(opts) == "table" and opts or {},
    }
    local get_val_fn = bind_method(ref_box, function() return wrapper.value end)
    local set_val_fn = bind_method(ref_box, function(v)
        local n = raw_tonumber(v)
        if n ~= nil then wrapper.value = n end
    end)
    wrapper.get_value = get_val_fn
    wrapper.getValue = get_val_fn
    wrapper.set_value = set_val_fn
    wrapper.setValue = set_val_fn
    local function num_of(x)
        if raw_type(x) == "number" then return x end
        local xmeta = raw_type(x) == "table" and shb_prop_meta[x] or nil
        if xmeta ~= nil and xmeta.kind == "decimal" then
            return raw_tonumber(xmeta.get_value()) or 0
        end
        return raw_tonumber(x)
    end
    raw_setmetatable(wrapper, {
        __add = function(a, b) return (num_of(a) or 0) + (num_of(b) or 0) end,
        __sub = function(a, b) return (num_of(a) or 0) - (num_of(b) or 0) end,
        __mul = function(a, b) return (num_of(a) or 0) * (num_of(b) or 0) end,
        __div = function(a, b) return (num_of(a) or 0) / (num_of(b) or 1) end,
        __mod = function(a, b) return (num_of(a) or 0) % (num_of(b) or 1) end,
        __pow = function(a, b) return (num_of(a) or 0) ^ (num_of(b) or 1) end,
        __unm = function(a) return -(num_of(a) or 0) end,
        __eq = function(a, b) return num_of(a) == num_of(b) end,
        __lt = function(a, b) return (num_of(a) or 0) < (num_of(b) or 0) end,
        __le = function(a, b) return (num_of(a) or 0) <= (num_of(b) or 0) end,
        __concat = concat_shb_values,
        __tostring = function(w) return raw_tostring(w.value) end,
    })
    ref_box.proxy = wrapper
    shb_prop_meta[wrapper] = {
        kind = "decimal",
        is_wrapper = true,
        get_value = function() return wrapper.value end,
        set_value = function(v)
            local n = raw_tonumber(v)
            if n ~= nil then wrapper.value = n end
        end,
    }
    return wrapper
end

local function make_simple_wrapper(kind, initial_val, opts)
    local ref_box = { proxy = nil }
    local wrapper = {
        value = initial_val,
        options = raw_type(opts) == "table" and opts or {},
    }
    local get_val_fn = bind_method(ref_box, function() return wrapper.value end)
    local set_val_fn = bind_method(ref_box, function(v)
        if kind == "paragraph" or kind == "color" then
            wrapper.value = v ~= nil and raw_tostring(v) or ""
        else
            wrapper.value = v
        end
    end)
    wrapper.get_value = get_val_fn
    wrapper.getValue = get_val_fn
    wrapper.set_value = set_val_fn
    wrapper.setValue = set_val_fn
    raw_setmetatable(wrapper, {
        __tostring = function(w)
            if raw_type(w.value) == "table" then
                return encode_json_value(w.value, 0, 12)
            end
            return raw_tostring(w.value ~= nil and w.value or "")
        end,
        __concat = concat_shb_values,
    })
    ref_box.proxy = wrapper
    shb_prop_meta[wrapper] = {
        kind = kind,
        is_wrapper = true,
        get_value = function() return wrapper.value end,
        set_value = function(v)
            if kind == "paragraph" or kind == "color" then
                wrapper.value = v ~= nil and raw_tostring(v) or ""
            else
                wrapper.value = v
            end
        end,
    }
    return wrapper
end

local function make_vector_wrapper(initial_val, opts)
    local ref_box = { proxy = nil }
    local vec = { x = 0, y = 0, z = nil }
    local function apply(v)
        if raw_type(v) == "table" then
            local vx = raw_tonumber(v.x ~= nil and v.x or v[1]) or 0
            local vy = raw_tonumber(v.y ~= nil and v.y or v[2]) or 0
            local vz_raw = v.z ~= nil and v.z or v[3]
            local vz = vz_raw ~= nil and raw_tonumber(vz_raw) or nil
            vec.x = vx
            vec.y = vy
            vec.z = vz
            vec[1] = vx
            vec[2] = vy
            vec[3] = vz
        end
    end
    apply(initial_val)
    local get_val_fn = bind_method(ref_box, function() return vec end)
    local set_val_fn = bind_method(ref_box, apply)
    local wrapper = {
        value = vec,
        options = raw_type(opts) == "table" and opts or {},
        get_value = get_val_fn,
        getValue = get_val_fn,
        set_value = set_val_fn,
        setValue = set_val_fn,
    }
    raw_setmetatable(wrapper, {
        __index = function(w, k)
            if k == "x" or k == "y" or k == "z" or k == 1 or k == 2 or k == 3 then
                return w.value[k]
            end
            return nil
        end,
        __tostring = function(w) return encode_json_value(w.value, 0, 8) end,
        __concat = concat_shb_values,
    })
    ref_box.proxy = wrapper
    shb_prop_meta[wrapper] = {
        kind = "vector",
        is_wrapper = true,
        get_value = function() return wrapper.value end,
        set_value = apply,
    }
    return wrapper
end

local function make_font_wrapper(initial_val, opts)
    local ref_box = { proxy = nil }
    local base = {
        fontFamily = "sans-serif",
        fontSize = 14,
        color = "#ffffff",
        fontWeight = "normal",
        fontStyle = "normal",
    }
    local function merge(v)
        if raw_type(v) == "table" then
            for k, val in raw_pairs(v) do
                base[k] = val
            end
        end
    end
    merge(initial_val)
    local get_val_fn = bind_method(ref_box, function() return base end)
    local set_val_fn = bind_method(ref_box, merge)
    local wrapper = {
        value = base,
        options = raw_type(opts) == "table" and opts or {},
        get_value = get_val_fn,
        getValue = get_val_fn,
        set_value = set_val_fn,
        setValue = set_val_fn,
    }
    raw_setmetatable(wrapper, {
        __index = function(w, k)
            return w.value[k]
        end,
        __tostring = function(w) return encode_json_value(w.value, 0, 8) end,
        __concat = concat_shb_values,
    })
    ref_box.proxy = wrapper
    shb_prop_meta[wrapper] = {
        kind = "font",
        is_wrapper = true,
        get_value = function() return wrapper.value end,
        set_value = merge,
    }
    return wrapper
end

local function is_data_uri(raw_url)
    if raw_type(raw_url) ~= "string" then
        return false
    end
    local trimmed = raw_str_match(raw_url, "^%s*(.-)%s*$") or ""
    return #trimmed >= 5 and raw_str_lower(raw_str_sub(trimmed, 1, 5)) == "data:"
end

local function compute_file_relative_path(raw_url)
    if raw_type(raw_url) ~= "string" then
        return ""
    end
    local trimmed = raw_str_match(raw_url, "^%s*(.-)%s*$") or ""
    if trimmed == "" or is_data_uri(trimmed) then
        return ""
    end
    local stripped = raw_str_gsub(trimmed, "^https?://[^/?#]+", "")
    local qpos = raw_str_find(stripped, "[?#]")
    if qpos ~= nil then
        stripped = raw_str_sub(stripped, 1, qpos - 1)
    end
    return stripped
end

local function make_file_handle(entry_holder, initial_val, opts)
    local ref_box = { proxy = nil }
    local state = {
        value = initial_val,
        name = "",
        path = "",
        url = "",
        relative_path = "",
        relativePath = "",
        size = 0,
        mimeType = "",
        content = nil,
    }
    local function extract_data_uri_mime(uri)
        if not is_data_uri(uri) then
            return ""
        end
        local trimmed = raw_str_match(uri, "^%s*(.-)%s*$") or ""
        local rest = raw_str_sub(trimmed, 6)
        local comma = raw_str_find(rest, ",", 1, true)
        if comma == nil then
            return ""
        end
        local header = raw_str_sub(rest, 1, comma - 1)
        local semi = raw_str_find(header, ";", 1, true)
        local mime = semi ~= nil and raw_str_sub(header, 1, semi - 1) or header
        return raw_str_match(mime, "^%s*(.-)%s*$") or ""
    end
    local function sync_from_raw(v)
        state.value = v
        if raw_type(v) == "string" then
            state.path = v
            state.url = v
            if is_data_uri(v) then
                state.name = ""
                state.mimeType = extract_data_uri_mime(v)
            else
                state.name = raw_str_match(v, "([^/\\?#]+)") and (raw_str_match(compute_file_relative_path(v), "([^/\\]+)$") or v) or ""
                state.mimeType = ""
            end
            state.size = 0
            state.content = nil
        elseif raw_type(v) == "table" then
            state.name = raw_tostring(v.name or v.fileName or "")
            state.path = raw_tostring(v.path or v.url or v.name or "")
            state.url = raw_tostring(v.url or v.dataUrl or v.path or "")
            state.size = raw_tonumber(v.size) or 0
            local raw_mime = raw_tostring(v.type or v.mimeType or "")
            state.mimeType = raw_mime ~= "" and raw_mime or extract_data_uri_mime(state.url)
            state.content = raw_type(v.content) == "string" and v.content or nil
        else
            state.name = ""
            state.path = ""
            state.url = ""
            state.size = 0
            state.mimeType = ""
            state.content = nil
        end
        local rel = compute_file_relative_path(state.url ~= "" and state.url or state.path)
        state.relative_path = rel
        state.relativePath = rel
    end
    sync_from_raw(initial_val)

    local function request_file(format)
        if raw_type(state.content) == "string" then
            if format == "text" then
                local f = make_future(entry_holder)
                shb_future_meta[f].resolve(state.content)
                return f
            elseif format == "json" then
                local f = make_future(entry_holder)
                local trimmed = raw_str_match(state.content, "^%s*(.-)%s*$") or ""
                if trimmed == "" then
                    shb_future_meta[f].resolve({})
                else
                    local parsed, jerr = decode_json(state.content)
                    if jerr ~= nil then
                        shb_future_meta[f].reject(jerr)
                    else
                        shb_future_meta[f].resolve(parsed)
                    end
                end
                return f
            end
        end
        local entry = entry_holder.entry
        if entry == nil or (state.path == "" and state.url == "" and raw_type(state.content) ~= "string") then
            local f = make_future(entry_holder)
            shb_future_meta[f].resolve(format == "json" and {} or "")
            return f
        end
        return send_script_rpc(entry, entry.target_node_id or "", "readFile", {
            file = state.value,
            path = state.url ~= "" and state.url or state.path,
            format = format,
        }, function(raw)
            if format == "json" and raw_type(raw) == "string" then
                local trimmed = raw_str_match(raw, "^%s*(.-)%s*$") or ""
                if trimmed == "" then
                    return {}
                end
                local parsed, jerr = decode_json(raw)
                if jerr ~= nil then
                    return nil, jerr
                end
                return parsed
            end
            return raw
        end)
    end

    local read_text_fn = bind_method(ref_box, function() return request_file("text") end)
    local read_json_fn = bind_method(ref_box, function() return request_file("json") end)
    local read_data_url_fn = bind_method(ref_box, function() return request_file("dataUrl") end)
    local is_empty_fn = bind_method(ref_box, function()
        return state.path == "" and state.url == "" and raw_type(state.content) ~= "string"
    end)

    local wrapper = {
        options = raw_type(opts) == "table" and opts or {},
        is_empty = is_empty_fn,
        isEmpty = is_empty_fn,
        read_text = read_text_fn,
        readText = read_text_fn,
        read_as_text = read_text_fn,
        readAsText = read_text_fn,
        read_json = read_json_fn,
        readJson = read_json_fn,
        read_as_json = read_json_fn,
        readAsJson = read_json_fn,
        read_data_url = read_data_url_fn,
        readDataUrl = read_data_url_fn,
        read_as_data_url = read_data_url_fn,
        readAsDataUrl = read_data_url_fn,
    }
    raw_setmetatable(wrapper, {
        __index = function(_, k)
            return state[k]
        end,
        __tostring = function() return state.name ~= "" and state.name or state.path end,
        __concat = concat_shb_values,
    })
    ref_box.proxy = wrapper
    shb_prop_meta[wrapper] = {
        kind = "file",
        is_wrapper = true,
        get_value = function() return state.value end,
        set_value = sync_from_raw,
    }
    return wrapper
end

local function normalize_field_value(raw_val)
    if raw_type(raw_val) == "string" and raw_val ~= "" then
        return { raw_val }
    end
    if raw_type(raw_val) == "table" then
        if is_array_table(raw_val) then
            return deep_copy_value(raw_val, 0)
        end
        if raw_rawget(raw_val, "field") ~= nil
            or raw_rawget(raw_val, "fieldName") ~= nil
            or raw_rawget(raw_val, "fieldId") ~= nil
            or raw_rawget(raw_val, "name") ~= nil
        then
            return { deep_copy_value(raw_val, 0) }
        end
    end
    return {}
end

local function dispatch_merged_field_read(entry_holder, field_list, cb, read_opts, skip_register)
    local entry = entry_holder.entry
    local refs = {}
    local prop_names = {}
    local list = (raw_type(field_list) == "table" and shb_prop_meta[field_list] ~= nil and shb_prop_meta[field_list].kind == "field")
        and { field_list }
        or (raw_type(field_list) == "table" and field_list or {})
    for i = 1, #list do
        local item = list[i]
        if raw_type(item) == "table" then
            local imeta = shb_prop_meta[item]
            if imeta ~= nil and imeta.kind == "field" then
                local pname = imeta.get_prop_name()
                if pname ~= nil then
                    prop_names[#prop_names + 1] = pname
                end
            end
            local val_list = (imeta ~= nil and imeta.kind == "field") and imeta.get_value() or item
            if raw_type(val_list) == "table" and is_array_table(val_list) then
                for j = 1, #val_list do
                    refs[#refs + 1] = val_list[j]
                end
            elseif raw_type(val_list) == "table" then
                refs[#refs + 1] = val_list
            end
        end
    end
    if entry == nil or scripts[entry.id] == nil then
        local f = make_future(entry_holder)
        shb_future_meta[f].resolve({})
        if raw_type(cb) == "function" and entry ~= nil then
            run_entry_async(entry, cb, {})
        end
        return f
    end
    local clean_opts = {}
    if raw_type(read_opts) == "table" then
        if raw_type(read_opts.dataFormat) == "string" then
            clean_opts.dataFormat = read_opts.dataFormat
        end
        if read_opts.callbackOnDataChanged == true then
            clean_opts.callbackOnDataChanged = true
        end
    end
    if clean_opts.callbackOnDataChanged and raw_type(cb) == "function" and not skip_register then
        entry.data_changed_subs[#entry.data_changed_subs + 1] = {
            target_id = entry.target_node_id or "",
            field_handles = list,
            prop_names = prop_names,
            opts = clean_opts,
            cb = cb,
        }
    end
    local future = send_script_rpc(entry, entry.target_node_id or "", "readFieldData", {
        fields = refs,
        propNames = prop_names,
        options = clean_opts,
    })
    if raw_type(cb) == "function" then
        future:and_then(function(data)
            cb(data)
        end)
    end
    return future
end

local function make_field_handle(entry_holder, opts_or_val, maybe_opts)
    local ref_box = { proxy = nil }
    local opts = raw_type(maybe_opts) == "table" and maybe_opts or (raw_type(opts_or_val) == "table" and not is_array_table(opts_or_val) and opts_or_val or {})
    local state = {
        value = normalize_field_value(raw_type(maybe_opts) == "table" and opts_or_val or raw_rawget(opts, "default") or raw_rawget(opts, "value")),
        prop_name = nil,
    }

    local read_data_fn = bind_method(ref_box, function(cb_or_opts, maybe_read_opts)
        local cb = raw_type(cb_or_opts) == "function" and cb_or_opts or nil
        local ropts = raw_type(cb_or_opts) == "function" and maybe_read_opts or cb_or_opts
        return dispatch_merged_field_read(entry_holder, { ref_box.proxy }, cb, ropts, false)
    end)

    local read_data_async_fn = bind_method(ref_box, function(ropts)
        return dispatch_merged_field_read(entry_holder, { ref_box.proxy }, nil, ropts, false)
    end)

    local wrapper = {
        options = opts,
        read_data = read_data_fn,
        readData = read_data_fn,
        read_data_async = read_data_async_fn,
        readDataAsync = read_data_async_fn,
    }
    raw_setmetatable(wrapper, {
        __index = function(_, k)
            if k == "value" then return state.value end
            return nil
        end,
        __tostring = function() return encode_json_value(state.value, 0, 8) end,
        __concat = concat_shb_values,
    })
    ref_box.proxy = wrapper
    shb_prop_meta[wrapper] = {
        kind = "field",
        is_wrapper = true,
        get_value = function() return state.value end,
        set_value = function(v) state.value = normalize_field_value(v) end,
        get_prop_name = function() return state.prop_name end,
        set_prop_name = function(pname) state.prop_name = pname end,
    }
    return wrapper
end

local function make_project_handle(entry_holder)
    local ref_box = { proxy = nil }

    local function proj()
        local entry = entry_holder.entry
        return entry ~= nil and entry.project_state or {}
    end

    local get_el_by_id = bind_method(ref_box, function(id)
        return make_element_handle(entry_holder, raw_type(id) == "string" and id or "")
    end)

    local get_els_by_name = bind_method(ref_box, function(name)
        local entry = entry_holder.entry
        local out = {}
        if entry == nil or raw_type(name) ~= "string" then
            return out
        end
        for id, node in raw_pairs(entry.scene_nodes) do
            if node.name == name then
                out[#out + 1] = make_element_handle(entry_holder, id)
            end
        end
        return out
    end)

    local get_all_els = bind_method(ref_box, function()
        local entry = entry_holder.entry
        local out = {}
        if entry == nil then return out end
        for id in raw_pairs(entry.scene_nodes) do
            out[#out + 1] = make_element_handle(entry_holder, id)
        end
        return out
    end)

    local apply_linkage_fn = bind_method(ref_box, function(filter)
        local entry = entry_holder.entry
        if entry == nil then return end
        send_fire_and_forget_rpc(entry, "__project__", "applyLinkage", { filter = filter })
    end)

    local withdraw_linkage_fn = bind_method(ref_box, function(names)
        local entry = entry_holder.entry
        if entry == nil then return end
        send_fire_and_forget_rpc(entry, "__project__", "withdrawLinkage", { names = names })
    end)

    local set_var_fn = bind_method(ref_box, function(name, value)
        local entry = entry_holder.entry
        if entry == nil or raw_type(name) ~= "string" then return end
        proj().variables[name] = value
        send_fire_and_forget_rpc(entry, "__project__", "setVariable", { name = name, value = value })
    end)

    local get_var_fn = bind_method(ref_box, function(name)
        if raw_type(name) ~= "string" then return nil end
        return deep_copy_value(proj().variables[name], 0)
    end)

    local switch_board_fn = bind_method(ref_box, function(target)
        local entry = entry_holder.entry
        if entry == nil then return end
        send_fire_and_forget_rpc(entry, "__project__", "switchBoard", { board = target })
    end)

    local apply_selection_fn = bind_method(ref_box, function(target, conditions)
        local entry = entry_holder.entry
        if entry == nil then return end
        local tid = "__project__"
        local sel = target
        if raw_type(target) == "string" and target ~= "" then
            tid = target
            sel = conditions ~= nil and conditions or {}
        elseif raw_type(target) == "table" and shb_prop_meta[target] ~= nil and shb_prop_meta[target].kind == "element" then
            tid = shb_prop_meta[target].get_target_id() or "__project__"
            sel = conditions ~= nil and conditions or {}
        end
        send_fire_and_forget_rpc(entry, tid, "applySelection", { selection = sel })
    end)

    local withdraw_selection_fn = bind_method(ref_box, function(target)
        local entry = entry_holder.entry
        if entry == nil then return end
        local tid = "__project__"
        if raw_type(target) == "string" and target ~= "" then
            tid = target
        elseif raw_type(target) == "table" and shb_prop_meta[target] ~= nil and shb_prop_meta[target].kind == "element" then
            tid = shb_prop_meta[target].get_target_id() or "__project__"
        end
        send_fire_and_forget_rpc(entry, tid, "withdrawSelection", {})
    end)

    local add_event_listener_fn = bind_method(ref_box, function(event_name, cb)
        return make_element_handle(entry_holder, "__board__"):add_event_listener(event_name, cb)
    end)

    local remove_event_listener_fn = bind_method(ref_box, function(event_name, cb)
        return make_element_handle(entry_holder, "__board__"):remove_event_listener(event_name, cb)
    end)

    local emit_fn = bind_method(ref_box, function(event_name, payload)
        return make_element_handle(entry_holder, "__board__"):emit(event_name, payload)
    end)

    local src = {
        get_element_by_id = get_el_by_id,
        getElementById = get_el_by_id,
        get_elements_by_name = get_els_by_name,
        getElementsByName = get_els_by_name,
        get_elements = get_all_els,
        getElements = get_all_els,
        get_all_elements = get_all_els,
        getAllElements = get_all_els,
        apply_linkage = apply_linkage_fn,
        applyLinkage = apply_linkage_fn,
        withdraw_linkage = withdraw_linkage_fn,
        withdrawLinkage = withdraw_linkage_fn,
        apply_selection = apply_selection_fn,
        applySelection = apply_selection_fn,
        withdraw_selection = withdraw_selection_fn,
        withdrawSelection = withdraw_selection_fn,
        add_event_listener = add_event_listener_fn,
        addEventListener = add_event_listener_fn,
        remove_event_listener = remove_event_listener_fn,
        removeEventListener = remove_event_listener_fn,
        emit = emit_fn,
        set_variable = set_var_fn,
        setVariable = set_var_fn,
        get_variable = get_var_fn,
        getVariable = get_var_fn,
        switch_board = switch_board_fn,
        switchBoard = switch_board_fn,
    }
    raw_setmetatable(src, {
        __index = function(_, key)
            local p = proj()
            if key == "id" then return p.id or "" end
            if key == "name" or key == "title" then return p.name or p.title or "" end
            if key == "current_board_id" or key == "currentBoardId" then return p.current_board_id or "" end
            if key == "current_board_name" or key == "currentBoardName" then return p.current_board_name or "" end
            if key == "variables" or key == "params" then return freeze_table(p.variables or {}, "project.variables") end
            return nil
        end,
    })
    local proxy = freeze_table(src, "Project")
    ref_box.proxy = proxy
    return proxy
end

local function make_iframe_handle(entry_holder)
    local ref_box = { proxy = nil }

    local off_msg_fn = bind_method(ref_box, function(cb)
        local entry = entry_holder.entry
        if entry == nil then return end
        if cb == nil then
            entry.iframe_listeners = {}
            return
        end
        for i = #entry.iframe_listeners, 1, -1 do
            if raw_rawequal(entry.iframe_listeners[i], cb) then
                raw_table_remove(entry.iframe_listeners, i)
            end
        end
    end)

    local on_msg_fn = bind_method(ref_box, function(cb)
        local entry = entry_holder.entry
        if entry == nil or raw_type(cb) ~= "function" then
            return function() end
        end
        entry.iframe_listeners[#entry.iframe_listeners + 1] = cb
        send_fire_and_forget_rpc(entry, entry.target_node_id or "", "subscribeIframeMessage", {})
        return function()
            off_msg_fn(ref_box.proxy, cb)
        end
    end)

    local post_msg_fn = bind_method(ref_box, function(data, target_origin)
        local entry = entry_holder.entry
        if entry == nil then return end
        send_fire_and_forget_rpc(entry, entry.target_node_id or "", "iframePostMessage", {
            data = data,
            targetOrigin = raw_type(target_origin) == "string" and target_origin or "*",
        })
    end)

    local src = {
        on_message = on_msg_fn,
        onMessage = on_msg_fn,
        off_message = off_msg_fn,
        offMessage = off_msg_fn,
        post_message = post_msg_fn,
        postMessage = post_msg_fn,
    }
    local proxy = freeze_table(src, "Iframe")
    ref_box.proxy = proxy
    return proxy
end

local function make_message_source_handle(entry_holder, reply_rpc_id, target_id)
    local ref_box = { proxy = nil }
    local post_fn = bind_method(ref_box, function(data, target_origin)
        local entry = entry_holder.entry
        if entry == nil then return end
        send_fire_and_forget_rpc(entry, target_id or "", "replyMessage", {
            replyId = reply_rpc_id,
            data = data,
            targetOrigin = raw_type(target_origin) == "string" and target_origin or "*",
        })
    end)
    local proxy = freeze_table({
        post_message = post_fn,
        postMessage = post_fn,
    }, "MessageSource")
    ref_box.proxy = proxy
    return proxy
end

local function make_fetch_response(raw_res)
    local body_text = raw_type(raw_res) == "table" and raw_tostring(raw_res.bodyText or raw_res.text or "") or ""
    local decoded_cache = nil
    local decoded_attempted = false
    local decoded_err = nil
    local ref_box = { proxy = nil }

    local text_fn = bind_method(ref_box, function()
        return body_text
    end)

    local json_fn = bind_method(ref_box, function()
        if not decoded_attempted then
            decoded_attempted = true
            local val, err = decode_json(body_text)
            decoded_cache = val
            decoded_err = err
        end
        if decoded_err ~= nil then
            return nil, decoded_err
        end
        return deep_copy_value(decoded_cache, 0), nil
    end)

    local headers_tbl = (raw_type(raw_res) == "table" and raw_type(raw_res.headers) == "table")
        and raw_res.headers or {}

    local src = {
        ok = raw_type(raw_res) == "table" and raw_res.ok == true or false,
        status = raw_type(raw_res) == "table" and (raw_tonumber(raw_res.status) or 0) or 0,
        statusText = raw_type(raw_res) == "table" and raw_tostring(raw_res.statusText or "") or "",
        url = raw_type(raw_res) == "table" and raw_tostring(raw_res.url or "") or "",
        headers = freeze_table(headers_tbl, "fetch.headers"),
        text = text_fn,
        json = json_fn,
    }
    local proxy = freeze_table(src, "FetchResponse")
    ref_box.proxy = proxy
    return proxy
end

local safe_paths = freeze_table({
    equals = function(a, b)
        return paths_equal(a, b)
    end,
    overlaps = function(a, b)
        if a == nil or b == nil then return false end
        return paths_overlap(normalize_path_segments(a), normalize_path_segments(b))
    end,
    join = function(...)
        local out = {}
        local n = raw_select("#", ...)
        for i = 1, n do
            local arg = raw_select(i, ...)
            local segs = normalize_path_segments(arg)
            for j = 1, #segs do
                out[#out + 1] = segs[j]
            end
        end
        return out
    end,
}, "Paths")

local safe_extension_helper = freeze_table({
    extend = function(def)
        return raw_type(def) == "table" and def or {}
    end,
    define = function(def)
        return raw_type(def) == "table" and def or {}
    end,
    create = function(def)
        return raw_type(def) == "table" and def or {}
    end,
    version = "1.0.0",
}, "Extension")

local function make_twin_api(script_id, target_node_id, state_table, fetch_impl)
    local raw_twin = {
        script_id = script_id,
        target_node_id = target_node_id,
        state = state_table,
    }

    function raw_twin.set_position(node_id, x, y, z, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        if not (is_finite_number(x) and is_finite_number(y) and is_finite_number(z)) then return end
        host_api.emit_patch(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            PATCH_POSITION,
            x, y, z,
            0, 0, 0,
            1, 1, 1,
            true,
            1.0
        )
    end

    function raw_twin.set_rotation(node_id, rx, ry, rz, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        if not (is_finite_number(rx) and is_finite_number(ry) and is_finite_number(rz)) then return end
        host_api.emit_patch(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            PATCH_ROTATION_DEG,
            0, 0, 0,
            rx, ry, rz,
            1, 1, 1,
            true,
            1.0
        )
    end

    function raw_twin.set_scale(node_id, sx, sy, sz, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        if not (is_finite_number(sx) and is_finite_number(sy) and is_finite_number(sz)) then return end
        host_api.emit_patch(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            PATCH_SCALE,
            0, 0, 0,
            0, 0, 0,
            sx, sy, sz,
            true,
            1.0
        )
    end

    function raw_twin.set_visible(node_id, visible, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        host_api.emit_patch(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            PATCH_VISIBLE,
            0, 0, 0,
            0, 0, 0,
            1, 1, 1,
            visible and true or false,
            1.0
        )
    end

    function raw_twin.set_opacity(node_id, opacity, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        if not is_finite_number(opacity) then return end
        host_api.emit_patch(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            PATCH_OPACITY,
            0, 0, 0,
            0, 0, 0,
            1, 1, 1,
            true,
            opacity
        )
    end

    function raw_twin.patch_node(node_id, patch, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" or raw_type(patch) ~= "table" then
            return
        end
        local flags = 0
        local px, py, pz = 0, 0, 0
        local rx, ry, rz = 0, 0, 0
        local sx, sy, sz = 1, 1, 1
        local visible = true
        local opacity = 1.0

        local x, y, z = normalize_vec3(patch.position)
        if x ~= nil then
            flags = flags | PATCH_POSITION
            px, py, pz = x, y, z
        end
        local ax, ay, az = normalize_vec3(patch.rotation or patch.rotation_deg)
        if ax ~= nil then
            flags = flags | PATCH_ROTATION_DEG
            rx, ry, rz = ax, ay, az
        end
        local kx, ky, kz = normalize_vec3(patch.scale)
        if kx ~= nil then
            flags = flags | PATCH_SCALE
            sx, sy, sz = kx, ky, kz
        end
        if patch.visible ~= nil then
            flags = flags | PATCH_VISIBLE
            visible = patch.visible and true or false
        end
        if is_finite_number(patch.opacity) then
            flags = flags | PATCH_OPACITY
            opacity = patch.opacity
        end
        if flags ~= 0 then
            host_api.emit_patch(
                raw_type(slot_id) == "string" and slot_id or "",
                node_id,
                flags,
                px, py, pz,
                rx, ry, rz,
                sx, sy, sz,
                visible,
                opacity
            )
        end
    end

    function raw_twin.switch_state(node_id, state_name, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        if raw_type(state_name) ~= "string" then return end
        host_api.emit_switch_state(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            state_name
        )
    end

    function raw_twin.select_nodes(node_ids, slot_id)
        local ids = {}
        if raw_type(node_ids) == "table" then
            local n = 0
            for i = 1, #node_ids do
                if raw_type(node_ids[i]) == "string" and node_ids[i] ~= "" then
                    n = n + 1
                    ids[n] = node_ids[i]
                end
            end
        elseif raw_type(node_ids) == "string" and node_ids ~= "" then
            ids[1] = node_ids
        end
        host_api.emit_select_nodes(raw_type(slot_id) == "string" and slot_id or "", ids)
    end

    function raw_twin.set_highlight(node_id, color, intensity, pulse_hz, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        local col = (raw_type(color) == "string" and color ~= "") and color or nil
        local eff_intensity
        if col == nil then
            eff_intensity = 0.0
        elseif is_finite_number(intensity) then
            eff_intensity = intensity
            if eff_intensity < 0.0 then eff_intensity = 0.0 end
            if eff_intensity > 16.0 then eff_intensity = 16.0 end
        else
            eff_intensity = 1.5
        end
        local eff_pulse = is_finite_number(pulse_hz) and pulse_hz or 0.0
        if eff_pulse < 0.0 then eff_pulse = 0.0 end
        if eff_pulse > 20.0 then eff_pulse = 20.0 end
        host_api.emit_node_highlight(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            col,
            eff_intensity,
            eff_pulse
        )
    end

    function raw_twin.set_emissive(node_id, color, intensity, slot_id)
        raw_twin.set_highlight(node_id, color, intensity, 0.0, slot_id)
    end

    function raw_twin.clear_highlight(node_id, slot_id)
        raw_twin.set_highlight(node_id, nil, 0.0, 0.0, slot_id)
    end

    function raw_twin.control_animation(node_id, opts, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" or raw_type(opts) ~= "table" then
            return
        end
        local act_raw = opts.action
        local act_code = 0
        if act_raw ~= nil then
            if raw_type(act_raw) == "string" then
                local mapped = ANIM_ACTION_MAP[raw_str_lower(act_raw)]
                if mapped == nil then return end
                act_code = mapped
            elseif is_finite_number(act_raw) and act_raw >= 0 and act_raw <= 3 then
                act_code = act_raw // 1
            else
                return
            end
        end
        local clip = nil
        if raw_type(opts.clip) == "string" and opts.clip ~= "" then
            clip = opts.clip
        elseif raw_type(opts.clip_name) == "string" and opts.clip_name ~= "" then
            clip = opts.clip_name
        end
        local speed = nil
        if is_finite_number(opts.speed) then
            speed = opts.speed
            if speed < 0.0 then speed = 0.0 end
            if speed > 100.0 then speed = 100.0 end
        end
        local loop_val = nil
        if opts.loop ~= nil then
            loop_val = opts.loop and true or false
        elseif opts.loop_anim ~= nil then
            loop_val = opts.loop_anim and true or false
        end
        local frame = nil
        if is_finite_number(opts.frame) then
            frame = opts.frame
            if frame < 0.0 then frame = 0.0 end
        end
        local slot = raw_type(slot_id) == "string" and slot_id
            or (raw_type(opts.slot_id) == "string" and opts.slot_id or "")
        host_api.emit_control_animation(slot, node_id, act_code, clip, speed, loop_val, frame)
    end

    function raw_twin.play_animation(node_id, clip_name, opts, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        local cfg = {}
        local eff_slot = slot_id
        if raw_type(clip_name) == "table" then
            for k, v in raw_pairs(clip_name) do
                cfg[k] = v
            end
            if eff_slot == nil and raw_type(opts) == "string" then
                eff_slot = opts
            end
        else
            if raw_type(opts) == "table" then
                for k, v in raw_pairs(opts) do
                    cfg[k] = v
                end
            elseif eff_slot == nil and raw_type(opts) == "string" then
                eff_slot = opts
            end
            if raw_type(clip_name) == "string" and clip_name ~= "" then
                cfg.clip = clip_name
            end
        end
        cfg.action = "play"
        raw_twin.control_animation(node_id, cfg, eff_slot)
    end

    function raw_twin.pause_animation(node_id, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        host_api.emit_control_animation(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            1,
            nil,
            nil,
            nil,
            nil
        )
    end

    function raw_twin.stop_animation(node_id, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        host_api.emit_control_animation(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            2,
            nil,
            nil,
            nil,
            0.0
        )
    end

    function raw_twin.seek_animation(node_id, frame, clip_name, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        if not is_finite_number(frame) then return end
        local clamped_frame = frame < 0.0 and 0.0 or frame
        local clip = (raw_type(clip_name) == "string" and clip_name ~= "") and clip_name or nil
        host_api.emit_control_animation(
            raw_type(slot_id) == "string" and slot_id or "",
            node_id,
            3,
            clip,
            nil,
            nil,
            clamped_frame
        )
    end

    function raw_twin.set_badge_text(node_id, text, opts, slot_id)
        if raw_type(node_id) ~= "string" or node_id == "" then return end
        local text_str = text ~= nil and raw_tostring(text) or ""
        local item_key = nil
        local color = nil
        local font_size = nil
        local slot = raw_type(slot_id) == "string" and slot_id or ""
        if raw_type(opts) == "string" then
            if opts ~= "" then
                color = opts
            end
        elseif raw_type(opts) == "table" then
            if raw_type(opts.item_key) == "string" and opts.item_key ~= "" then
                item_key = opts.item_key
            end
            local raw_col = opts.color or opts.text_color
            if raw_type(raw_col) == "string" and raw_col ~= "" then
                color = raw_col
            end
            if is_finite_number(opts.font_size) then
                font_size = opts.font_size
                if font_size < 9.0 then font_size = 9.0 end
                if font_size > 150.0 then font_size = 150.0 end
            end
            if slot == "" and raw_type(opts.slot_id) == "string" then
                slot = opts.slot_id
            end
        end
        host_api.emit_badge_text(slot, node_id, item_key, text_str, color, font_size)
    end

    function raw_twin.set_label_text(node_id, text, opts, slot_id)
        raw_twin.set_badge_text(node_id, text, opts, slot_id)
    end

    function raw_twin.set_camera_pose(pos, target)
        local px, py, pz = normalize_vec3(pos)
        local tx, ty, tz = normalize_vec3(target)
        if px ~= nil and tx ~= nil then
            host_api.emit_camera_pose(px, py, pz, tx, ty, tz)
        end
    end

    function raw_twin.fly_to_preset(camera_id, preset_id, duration_sec)
        if raw_type(camera_id) ~= "string" or raw_type(preset_id) ~= "string" then return end
        local dur = is_finite_number(duration_sec) and duration_sec or 0.6
        if dur < 0 then dur = 0 end
        host_api.emit_fly_to_preset(camera_id, preset_id, dur)
    end

    function raw_twin.raise_alarm(code, message, severity, node_id)
        local sev_num = 1
        if raw_type(severity) == "string" then
            sev_num = SEVERITY_MAP[raw_str_lower(severity)] or 1
        elseif raw_type(severity) == "number" then
            if severity <= 0 then sev_num = 0
            elseif severity >= 2 then sev_num = 2
            else sev_num = 1 end
        end
        local nid = raw_type(node_id) == "string" and node_id ~= "" and node_id or target_node_id
        host_api.emit_alarm(
            script_id,
            nid,
            sev_num,
            raw_tostring(code or "ALARM"),
            raw_tostring(message or "")
        )
    end

    function raw_twin.emit_event(event_name, payload, target_override)
        if raw_type(event_name) ~= "string" or event_name == "" then return end
        if raw_str_sub(event_name, 1, 6) == "__shb_" then
            raw_error("sandbox: event name prefix '__shb_' is reserved", 2)
        end
        local payload_str
        if payload == nil then
            payload_str = "{}"
        elseif raw_type(payload) == "string" then
            payload_str = payload
        else
            payload_str = encode_json_value(payload, 0, 16)
        end
        local nid = raw_type(target_override) == "string" and target_override ~= "" and target_override or target_node_id
        host_api.emit_event(script_id, nid, event_name, payload_str)
    end

    function raw_twin.log(message, level)
        local lvl = 1
        if raw_type(level) == "string" then
            lvl = LOG_LEVEL_MAP[raw_str_lower(level)] or 1
        end
        host_api.emit_log(script_id, lvl, raw_tostring(message))
    end

    function raw_twin.get_node(node_id)
        if raw_type(node_id) ~= "string" or node_id == "" then
            return nil
        end
        return freeze_node_snapshot(host_api.get_node(node_id))
    end

    function raw_twin.get_telemetry(node_id, metric)
        if raw_type(node_id) ~= "string" or raw_type(metric) ~= "string" then
            return nil
        end
        return freeze_telemetry_sample(host_api.get_telemetry(node_id, metric))
    end

    if raw_type(fetch_impl) == "function" then
        raw_twin.fetch = fetch_impl
    end

    return freeze_table(raw_twin, "twin")
end

local function create_script_env(script_id, target_node_id)
    local state_table = {}
    local entry_holder = { entry = nil }

    local function fetch_impl(url, opts_or_cb, maybe_cb)
        if raw_type(url) ~= "string" or url == "" then
            local f = make_future(entry_holder)
            shb_future_meta[f].reject("fetch: non-empty url string expected")
            return f
        end
        local opts = nil
        local cb = nil
        if raw_type(opts_or_cb) == "function" then
            cb = opts_or_cb
        elseif raw_type(opts_or_cb) == "table" then
            opts = opts_or_cb
            if raw_type(maybe_cb) == "function" then
                cb = maybe_cb
            end
        end
        local clean_opts = {}
        if raw_type(opts) == "table" then
            if raw_type(opts.method) == "string" then clean_opts.method = opts.method end
            if raw_type(opts.headers) == "table" then clean_opts.headers = opts.headers end
            if opts.body ~= nil then clean_opts.body = opts.body end
            if raw_tonumber(opts.timeout) ~= nil then clean_opts.timeout = raw_tonumber(opts.timeout) end
            if raw_tonumber(opts.timeoutMs) ~= nil then clean_opts.timeoutMs = raw_tonumber(opts.timeoutMs) end
            if opts.proxy == true then clean_opts.proxy = true end
        end
        local entry = entry_holder.entry
        local future = send_script_rpc(
            entry,
            (entry ~= nil and entry.target_node_id) or "",
            "fetch",
            { url = url, options = clean_opts },
            make_fetch_response
        )
        if cb ~= nil then
            future:and_then(function(res) cb(res, nil) end):catch(function(err) cb(nil, err) end)
        end
        return future
    end

    local twin_api = make_twin_api(script_id, target_node_id, state_table, fetch_impl)
    local env = {}

    local function safe_print(...)
        local n = raw_select("#", ...)
        local parts = {}
        for i = 1, n do
            parts[i] = raw_tostring(raw_select(i, ...))
        end
        host_api.emit_log(script_id, 1, raw_concat(parts, "\t"))
    end

    local function safe_warn(...)
        local n = raw_select("#", ...)
        local parts = {}
        for i = 1, n do
            parts[i] = raw_tostring(raw_select(i, ...))
        end
        host_api.emit_log(script_id, 2, raw_concat(parts, ""))
    end

    local function format_console_arg(v)
        local t = raw_type(v)
        if t == "nil" then
            return "nil"
        elseif t == "table" then
            local pmeta = shb_prop_meta[v]
            if pmeta ~= nil then
                if pmeta.kind == "element" then
                    local nm = v.name
                    return raw_tostring((nm ~= nil and nm ~= "") and nm or v.id)
                elseif pmeta.is_wrapper then
                    return raw_tostring(v)
                end
            end
            return encode_json_value(v, 0, 12)
        end
        return raw_tostring(v)
    end

    local function emit_console_log(level, ...)
        local n = raw_select("#", ...)
        local parts = {}
        for i = 1, n do
            parts[i] = format_console_arg(raw_select(i, ...))
        end
        host_api.emit_log(script_id, level, raw_concat(parts, " "))
    end

    local safe_console = freeze_table({
        debug = function(...) emit_console_log(0, ...) end,
        log = function(...) emit_console_log(1, ...) end,
        info = function(...) emit_console_log(1, ...) end,
        warn = function(...) emit_console_log(2, ...) end,
        error = function(...) emit_console_log(3, ...) end,
    }, "console")

    local function make_color_desc(v, o)
        return make_simple_wrapper("color", v ~= nil and raw_tostring(v) or "#ffffff", o)
    end
    local function make_para_desc(v, o)
        return make_simple_wrapper("paragraph", v ~= nil and raw_tostring(v) or "", o)
    end
    local function make_sel_desc(v, o)
        return make_simple_wrapper("select", v, o)
    end
    local function make_vec_desc(v, o)
        return make_vector_wrapper(v, o)
    end
    local function make_font_desc(v, o)
        return make_font_wrapper(v, o)
    end
    local function make_file_desc(v, o)
        return make_file_handle(entry_holder, v, o)
    end
    local function make_field_desc(a, b)
        return make_field_handle(entry_holder, a, b)
    end

    local field_box = { proxy = nil }
    local field_read_data_static = bind_method(field_box, function(fields, cb, ropts)
        if raw_type(cb) == "table" and ropts == nil then
            ropts = cb
            cb = nil
        end
        return dispatch_merged_field_read(entry_holder, fields, cb, ropts, false)
    end)
    local field_read_async_static = bind_method(field_box, function(fields, ropts)
        return dispatch_merged_field_read(entry_holder, fields, nil, ropts, false)
    end)
    local script_field_api = freeze_callable_table({
        default = make_field_desc,
        read_data = field_read_data_static,
        readData = field_read_data_static,
        read_data_async = field_read_async_static,
        readDataAsync = field_read_async_static,
    }, make_field_desc, "Field")
    field_box.proxy = script_field_api

    local function resolve_active_target(explicit_id)
        local entry = entry_holder.entry
        if raw_type(explicit_id) == "string" and explicit_id ~= "" then
            return explicit_id
        end
        return entry ~= nil and entry.target_node_id or ""
    end

    local script_element_api = freeze_table({
        empty = function(opts)
            return make_element_handle(entry_holder, "", opts)
        end,
        default = function(opts)
            return make_element_handle(entry_holder, "", opts)
        end,
        set_prop = function(path, val)
            local entry = entry_holder.entry
            if entry == nil or entry.element == nil then return end
            entry.element:set_option(path, val)
        end,
        setProp = function(path, val)
            local entry = entry_holder.entry
            if entry == nil or entry.element == nil then return end
            entry.element:set_option(path, val)
        end,
        get_prop = function(path)
            local entry = entry_holder.entry
            if entry == nil or entry.element == nil then return nil end
            return entry.element:get_option(path)
        end,
        getProp = function(path)
            local entry = entry_holder.entry
            if entry == nil or entry.element == nil then return nil end
            return entry.element:get_option(path)
        end,
    }, "Element")

    local function read_file_static(file_or_url, format)
        if raw_type(file_or_url) == "table" then
            local fmeta = shb_prop_meta[file_or_url]
            if fmeta ~= nil and fmeta.kind == "file" then
                if format == "json" then
                    return file_or_url:read_json()
                elseif format == "dataUrl" then
                    return file_or_url:read_data_url()
                end
                return file_or_url:read_text()
            end
        end
        local tmp = make_file_handle(entry_holder, file_or_url)
        if format == "json" then
            return tmp:read_json()
        elseif format == "dataUrl" then
            return tmp:read_data_url()
        end
        return tmp:read_text()
    end

    local script_file_api = freeze_callable_table({
        default = make_file_desc,
        read_text = function(file_or_url) return read_file_static(file_or_url, "text") end,
        readText = function(file_or_url) return read_file_static(file_or_url, "text") end,
        read_as_text = function(file_or_url) return read_file_static(file_or_url, "text") end,
        readAsText = function(file_or_url) return read_file_static(file_or_url, "text") end,
        read_json = function(file_or_url) return read_file_static(file_or_url, "json") end,
        readJson = function(file_or_url) return read_file_static(file_or_url, "json") end,
        read_as_json = function(file_or_url) return read_file_static(file_or_url, "json") end,
        readAsJson = function(file_or_url) return read_file_static(file_or_url, "json") end,
        read_data_url = function(file_or_url) return read_file_static(file_or_url, "dataUrl") end,
        readDataUrl = function(file_or_url) return read_file_static(file_or_url, "dataUrl") end,
        read_as_data_url = function(file_or_url) return read_file_static(file_or_url, "dataUrl") end,
        readAsDataUrl = function(file_or_url) return read_file_static(file_or_url, "dataUrl") end,
    }, make_file_desc, "File")

    local script_extension_api = freeze_table({
        extend = safe_extension_helper.extend,
        define = safe_extension_helper.define,
        create = safe_extension_helper.create,
        version = safe_extension_helper.version,
        set_param = function(k, v)
            local entry = entry_holder.entry
            if entry == nil or entry.project == nil then return end
            entry.project:set_variable(k, v)
        end,
        setParam = function(k, v)
            local entry = entry_holder.entry
            if entry == nil or entry.project == nil then return end
            entry.project:set_variable(k, v)
        end,
        get_params = function()
            local entry = entry_holder.entry
            if entry == nil or entry.project == nil then return {} end
            return entry.project.variables
        end,
        getParams = function()
            local entry = entry_holder.entry
            if entry == nil or entry.project == nil then return {} end
            return entry.project.variables
        end,
        emit = function(event_name, event_payload, target_id)
            local entry = entry_holder.entry
            if entry == nil or raw_type(event_name) ~= "string" or event_name == "" then return end
            send_fire_and_forget_rpc(entry, resolve_active_target(target_id), "emitEvent", {
                eventName = event_name,
                payload = event_payload,
            })
        end,
        on = function(event_name, cb)
            local entry = entry_holder.entry
            if entry == nil or raw_type(event_name) ~= "string" or event_name == "" or raw_type(cb) ~= "function" then
                return function() end
            end
            return make_element_handle(entry_holder, "__board__"):add_event_listener(event_name, cb)
        end,
        off = function(event_name, cb)
            local entry = entry_holder.entry
            if entry == nil or raw_type(event_name) ~= "string" or event_name == "" then return end
            make_element_handle(entry_holder, "__board__"):remove_event_listener(event_name, cb)
        end,
        once = function(event_name, cb)
            local entry = entry_holder.entry
            if entry == nil or raw_type(event_name) ~= "string" or event_name == "" or raw_type(cb) ~= "function" then
                return function() end
            end
            local board_el = make_element_handle(entry_holder, "__board__")
            local unsub = nil
            unsub = board_el:add_event_listener(event_name, function(ev)
                if unsub ~= nil then unsub() end
                cb(ev)
            end)
            return unsub
        end,
        navigate_board = function(board)
            local entry = entry_holder.entry
            if entry == nil or entry.project == nil then return end
            entry.project:switch_board(board)
        end,
        navigateBoard = function(board)
            local entry = entry_holder.entry
            if entry == nil or entry.project == nil then return end
            entry.project:switch_board(board)
        end,
        switch_state = function(state_id, target_id)
            local entry = entry_holder.entry
            if entry == nil then return end
            local tid = raw_type(target_id) == "string" and target_id or ""
            send_fire_and_forget_rpc(entry, tid, "switchState", {
                stateId = raw_tostring(state_id or ""),
            })
        end,
        switchState = function(state_id, target_id)
            local entry = entry_holder.entry
            if entry == nil then return end
            local tid = raw_type(target_id) == "string" and target_id or ""
            send_fire_and_forget_rpc(entry, tid, "switchState", {
                stateId = raw_tostring(state_id or ""),
            })
        end,
    }, "Extension")

    local script_element_array_api = freeze_table({
        empty = function(opts)
            return make_element_array_wrapper(entry_holder, {}, opts)
        end,
        default = function(opts)
            return make_element_array_wrapper(entry_holder, {}, opts)
        end,
    }, "ElementArray")

    -- Text-only `load` bound strictly to the script's isolated environment.
    local function safe_load(chunk, chunkname, mode, custom_env)
        if mode ~= nil and mode ~= "t" then
            return nil, "sandbox: binary bytecode loading is disabled (text mode 't' only)"
        end
        local target_env = custom_env
        if target_env == nil then
            target_env = env
        end
        return raw_load(chunk, chunkname or "@script", "t", target_env)
    end

    local base = {
        _VERSION = raw_version,
        assert = raw_assert,
        error = raw_error,
        getmetatable = raw_getmetatable,
        setmetatable = safe_setmetatable,
        ipairs = raw_ipairs,
        pairs = raw_pairs,
        next = raw_next,
        pcall = safe_pcall,
        xpcall = safe_xpcall,
        rawequal = raw_rawequal,
        rawget = raw_rawget,
        rawlen = raw_rawlen,
        rawset = safe_rawset,
        select = raw_select,
        tonumber = raw_tonumber,
        tostring = raw_tostring,
        type = raw_type,
        load = safe_load,
        print = safe_print,
        warn = safe_warn,
        console = safe_console,
        json = safe_json,
        Paths = safe_paths,
        Extension = script_extension_api,
        Decimal = freeze_callable_table({ default = make_decimal_wrapper }, make_decimal_wrapper, "Decimal"),
        Vector = freeze_callable_table({ default = make_vec_desc }, make_vec_desc, "Vector"),
        Select = freeze_callable_table({ default = make_sel_desc }, make_sel_desc, "Select"),
        Color = freeze_callable_table({ default = make_color_desc }, make_color_desc, "Color"),
        Paragraph = freeze_callable_table({ default = make_para_desc }, make_para_desc, "Paragraph"),
        Font = freeze_callable_table({ default = make_font_desc }, make_font_desc, "Font"),
        File = script_file_api,
        Field = script_field_api,
        Element = script_element_api,
        ElementArray = script_element_array_api,
        fetch = fetch_impl,
        async = function(fn)
            return function(...)
                return run_entry_async(entry_holder.entry, fn, ...)
            end
        end,
        math = safe_math,
        string = safe_string,
        table = safe_table,
        utf8 = safe_utf8,
        coroutine = safe_coroutine,
        twin = twin_api,
        dt = twin_api,
    }

    raw_setmetatable(env, {
        __index = base,
        __metatable = false,
    })
    env._G = env

    local ctx = freeze_table({
        script_id = script_id,
        target_node_id = target_node_id,
        twin = twin_api,
        dt = twin_api,
        state = state_table,
    }, "ctx")

    return env, ctx, entry_holder
end

local function make_lazy_snapshot(tick_seq, dt_sec, elapsed_sec, frozen_telemetry, frozen_events)
    local node_cache = {}
    local nodes_proxy = {}
    frozen_tables[nodes_proxy] = "snapshot.nodes"
    raw_setmetatable(nodes_proxy, {
        __index = function(_, key)
            if raw_type(key) ~= "string" then return nil end
            local cached = node_cache[key]
            if cached ~= nil then
                return cached == false and nil or cached
            end
            local fetched = freeze_node_snapshot(host_api.get_node(key))
            node_cache[key] = fetched ~= nil and fetched or false
            return fetched
        end,
        __newindex = function()
            raw_error("sandbox: snapshot.nodes is read-only", 2)
        end,
        __metatable = false,
    })

    local metric_proxy_cache = {}
    local telemetry_by_node = {}
    frozen_tables[telemetry_by_node] = "snapshot.telemetry"
    raw_setmetatable(telemetry_by_node, {
        __index = function(_, node_id)
            if raw_type(node_id) ~= "string" then return nil end
            local cached = metric_proxy_cache[node_id]
            if cached ~= nil then
                return cached
            end
            local metric_proxy = {}
            frozen_tables[metric_proxy] = "snapshot.telemetry"
            raw_setmetatable(metric_proxy, {
                __index = function(_, metric)
                    if raw_type(metric) ~= "string" then return nil end
                    local sample = host_api.get_telemetry(node_id, metric)
                    if sample == nil then return nil end
                    if sample.value ~= nil then return to_float(sample.value, nil) end
                    return sample.text
                end,
                __newindex = function()
                    raw_error("sandbox: snapshot.telemetry is read-only", 2)
                end,
                __metatable = false,
            })
            metric_proxy_cache[node_id] = metric_proxy
            return metric_proxy
        end,
        __newindex = function()
            raw_error("sandbox: snapshot.telemetry is read-only", 2)
        end,
        __metatable = false,
    })

    return freeze_table({
        tick_seq = tick_seq,
        dt = to_float(dt_sec, 0.0),
        elapsed = to_float(elapsed_sec, 0.0),
        nodes = nodes_proxy,
        telemetry = telemetry_by_node,
        telemetry_list = frozen_telemetry,
        events = frozen_events,
    }, "snapshot")
end

local function resolve_callback(entry, name)
    if raw_type(entry.exports) == "table" then
        local exported = raw_rawget(entry.exports, name)
        if raw_type(exported) == "function" then
            return exported
        end
    end
    local fn = raw_rawget(entry.env, name)
    if raw_type(fn) == "function" then
        return fn
    end
    return nil
end

-- Privileged runtime controller returned to host (never placed into _G).
local runtime = {}

function runtime.configure_policy(max_instructions, max_duration_ms, max_memory_bytes)
    policy.max_instructions = max_instructions or 200000
    policy.max_duration_ms = max_duration_ms or 50
    policy.max_memory_bytes = max_memory_bytes or (16 * 1024 * 1024)
end

function runtime.gc_collect()
    if raw_collectgarbage ~= nil then
        raw_collectgarbage("collect")
    end
end

-- Returns "" when syntax is valid Lua 5.4, or the compiler diagnostic string when invalid.
-- Single return value guarantees identical marshaling on both mlua and Wasmoon.
function runtime.validate_syntax(code)
    local chunk, err = raw_load(raw_tostring(code or ""), "@validate", "t", {})
    if chunk == nil then
        return raw_tostring(err)
    end
    return ""
end

local EXT_LIFECYCLE_KEYS = {
    created = true,
    mounted = true,
    ready = true,
    update = true,
    destroy = true,
    on_enable = true,
    on_disable = true,
    on_property_changed = true,
    onEnable = true,
    onDisable = true,
    onPropertyChanged = true,
}

local function resolve_ext_fn(entry, snake_name, camel_name)
    local ext = entry.ext_instance
    if raw_type(ext) == "table" then
        local fn = raw_rawget(ext, snake_name)
        if raw_type(fn) == "function" then
            return fn
        end
        if camel_name ~= nil then
            local cfn = raw_rawget(ext, camel_name)
            if raw_type(cfn) == "function" then
                return cfn
            end
        end
    end
    return nil
end

local function detect_extension_table(ret, env)
    if raw_type(ret) == "table" then
        for k, v in raw_pairs(ret) do
            if EXT_LIFECYCLE_KEYS[k] and raw_type(v) == "function" then
                return true, ret
            end
            if raw_type(v) == "table" and shb_prop_meta[v] ~= nil then
                return true, ret
            end
        end
    end
    if ret == nil then
        local captured = {}
        local found = false
        for k in raw_pairs(EXT_LIFECYCLE_KEYS) do
            local gfn = raw_rawget(env, k)
            if raw_type(gfn) == "function" then
                found = true
                raw_rawset(captured, k, gfn)
            end
        end
        if found then
            return true, captured
        end
    end
    return false, ret
end

local function set_extension_enabled(entry, next_enabled, notify_host)
    if entry == nil or not entry.is_extension then
        return
    end
    local prev = entry.ext_enabled ~= false
    local nxt = next_enabled == true
    if prev == nxt then
        return
    end
    entry.ext_enabled = nxt
    if notify_host then
        send_fire_and_forget_rpc(entry, entry.target_node_id or "", "setEnabled", { enabled = nxt })
    end
    if nxt then
        if entry.ext_pending_mount and not entry.ext_mounted then
            entry.ext_pending_mount = false
            entry.ext_mounted = true
            entry.lifecycle_phase = 2
            local queue = entry.when_mounted_queue
            entry.when_mounted_queue = {}
            for q = 1, #queue do
                queue[q]()
            end
            local mfn = resolve_ext_fn(entry, "mounted")
            if mfn ~= nil then
                run_entry_async(entry, mfn, entry.ext_instance)
            end
        end
        if entry.ext_pending_ready and not entry.ext_ready then
            entry.ext_pending_ready = false
            entry.lifecycle_phase = 3
            entry.ext_ready = true
            local rfn = resolve_ext_fn(entry, "ready")
            if rfn ~= nil then
                run_entry_async(entry, rfn, entry.ext_instance)
            end
        end
    end
    local hook_fn = nxt
        and resolve_ext_fn(entry, "on_enable", "onEnable")
        or resolve_ext_fn(entry, "on_disable", "onDisable")
    if hook_fn ~= nil then
        run_entry_async(entry, hook_fn, entry.ext_instance)
    end
end

local function apply_extension_prop(entry, prop_name, value, fire_callback)
    if entry == nil or not entry.is_extension or raw_type(prop_name) ~= "string" then
        return
    end
    if prop_name == "enabled" then
        set_extension_enabled(entry, value == true, false)
        return
    end
    local ext = entry.ext_instance
    if raw_type(ext) ~= "table" then
        return
    end
    local cur = raw_rawget(ext, prop_name)
    local pmeta = raw_type(cur) == "table" and shb_prop_meta[cur] or nil
    if pmeta ~= nil then
        local kind = pmeta.kind
        if kind == "element" then
            local tid = raw_type(value) == "table" and (value.id or value.targetLayerId or value.value) or value
            pmeta.set_target_id(raw_type(tid) == "string" and tid or "")
        elseif kind == "elementArray" then
            pmeta.set_target_ids(raw_type(value) == "table" and value or {})
        elseif pmeta.set_value ~= nil then
            pmeta.set_value(value)
        end
    else
        raw_rawset(ext, prop_name, deep_copy_value(value, 0))
    end
    if fire_callback and entry.ext_enabled ~= false then
        local cb = resolve_ext_fn(entry, "on_property_changed", "onPropertyChanged")
        if cb ~= nil then
            run_entry_async(entry, cb, ext, prop_name)
        end
        for i = 1, #entry.data_changed_subs do
            local sub = entry.data_changed_subs[i]
            if sub.prop_names ~= nil then
                local matched = false
                for p = 1, #sub.prop_names do
                    if sub.prop_names[p] == prop_name then
                        matched = true
                        break
                    end
                end
                if matched then
                    dispatch_merged_field_read(entry.entry_holder, sub.field_handles, sub.cb, sub.opts, true)
                end
            end
        end
    end
end

local function attach_extension_instance(entry)
    local ext = entry.ext_instance
    if raw_type(ext) ~= "table" then
        return
    end
    if raw_rawget(ext, "enabled") == false then
        entry.ext_enabled = false
        raw_rawset(ext, "enabled", nil)
    elseif raw_rawget(ext, "enabled") == true then
        entry.ext_enabled = true
        raw_rawset(ext, "enabled", nil)
    end
    for k, v in raw_pairs(ext) do
        local pmeta = raw_type(v) == "table" and shb_prop_meta[v] or nil
        if pmeta ~= nil and pmeta.kind == "field" and raw_type(pmeta.set_prop_name) == "function" then
            pmeta.set_prop_name(raw_tostring(k))
        end
    end
    if raw_getmetatable(ext) == nil then
        raw_setmetatable(ext, {
            __index = function(tbl, key)
                if key == "element" then
                    return entry.element
                elseif key == "project" then
                    return entry.project
                elseif key == "iframe" then
                    return entry.iframe
                elseif key == "enabled" then
                    return entry.ext_enabled
                end
                if raw_type(key) == "string" then
                    local getter = raw_rawget(tbl, "get_" .. key)
                    if raw_type(getter) == "function" then
                        return getter(tbl)
                    end
                end
                return nil
            end,
            __newindex = function(tbl, key, val)
                if key == "enabled" then
                    set_extension_enabled(entry, val == true, true)
                    return
                end
                if raw_type(key) == "string" then
                    local setter = raw_rawget(tbl, "set_" .. key)
                    if raw_type(setter) == "function" then
                        setter(tbl, val)
                        return
                    end
                end
                raw_rawset(tbl, key, val)
            end,
        })
    end
end

local function target_entries_for_id(script_id)
    if raw_type(script_id) == "string" and script_id ~= "" then
        local e = scripts[script_id]
        return e ~= nil and { e } or {}
    end
    local all = {}
    for i = 1, #script_order do
        local e = scripts[script_order[i]]
        if e ~= nil then
            all[#all + 1] = e
        end
    end
    return all
end

local function handle_internal_shb_event(normalized_target, event_name, payload_json)
    local payload = {}
    if raw_type(payload_json) == "string" and payload_json ~= "" then
        local parsed = decode_json(payload_json)
        if raw_type(parsed) == "table" then
            payload = parsed
        end
    end

    if event_name == "__shb_rpc_reply__" then
        local entry = raw_type(payload.scriptId) == "string" and scripts[payload.scriptId] or nil
        if entry == nil or raw_type(payload.rpcId) ~= "string" then
            return 0
        end
        local pending = entry.pending_rpcs[payload.rpcId]
        if pending == nil then
            return 0
        end
        entry.pending_rpcs[payload.rpcId] = nil
        if entry.pending_rpc_count > 0 then
            entry.pending_rpc_count = entry.pending_rpc_count - 1
        end
        if payload.ok == false then
            shb_future_meta[pending.future].reject(payload.error or "rpc error")
        else
            local out = payload.result
            local transform_err = nil
            if raw_type(pending.transform) == "function" then
                out, transform_err = pending.transform(out)
            end
            if transform_err ~= nil then
                shb_future_meta[pending.future].reject(transform_err)
            else
                shb_future_meta[pending.future].resolve(out)
            end
        end
        return 1
    end

    if event_name == "__shb_state_sync__" then
        local targets = target_entries_for_id(payload.scriptId)
        for i = 1, #targets do
            local entry = targets[i]
            if raw_type(payload.scriptId) == "string" and payload.scriptId ~= "" and not entry.is_extension then
                entry.is_extension = true
                if entry.ext_instance == nil then
                    entry.ext_instance = entry.exports or {}
                end
                attach_extension_instance(entry)
            end
            if raw_type(payload.project) == "table" then
                local p = payload.project
                if raw_type(p.id) == "string" then entry.project_state.id = p.id end
                if raw_type(p.name) == "string" then entry.project_state.name = p.name end
                if raw_type(p.title) == "string" then entry.project_state.title = p.title end
                if raw_type(p.currentBoardId) == "string" then entry.project_state.current_board_id = p.currentBoardId end
                if raw_type(p.currentBoardName) == "string" then entry.project_state.current_board_name = p.currentBoardName end
                if raw_type(p.variables) == "table" then
                    for vk, vv in raw_pairs(p.variables) do
                        entry.project_state.variables[vk] = deep_copy_value(vv, 0)
                    end
                end
            end
            if raw_type(payload.nodes) == "table" then
                if payload.replaceNodes == true then
                    entry.scene_nodes = {}
                end
                for nid, node in raw_pairs(payload.nodes) do
                    if raw_type(node) == "table" then
                        entry.scene_nodes[nid] = {
                            id = node.id or nid,
                            key = node.key or nid,
                            name = node.name or "",
                            type = node.type or "",
                            visible = node.visible ~= false,
                            parent_id = node.parentId or "",
                            child_ids = raw_type(node.childIds) == "table" and node.childIds or {},
                            options = raw_type(node.options) == "table" and deep_copy_value(node.options, 0) or {},
                            full_data = node.fullData ~= nil and deep_copy_value(node.fullData, 0) or nil,
                        }
                    end
                end
            end
            if raw_type(payload.elementId) == "string" and payload.elementId ~= "" then
                entry.target_node_id = payload.elementId
                local emeta = shb_prop_meta[entry.element]
                if emeta ~= nil and emeta.set_target_id ~= nil then
                    emeta.set_target_id(payload.elementId)
                end
            end
            if payload.enabled ~= nil then
                entry.ext_enabled = payload.enabled == true
            end
            if raw_type(payload.settings) == "table" then
                for k, v in raw_pairs(payload.settings) do
                    apply_extension_prop(entry, raw_tostring(k), v, false)
                end
            end
        end
        return #targets > 0 and 1 or 0
    end

    if event_name == "__shb_lifecycle__" then
        local targets = target_entries_for_id(payload.scriptId)
        local phase = payload.phase
        local executed = 0
        for i = 1, #targets do
            local entry = targets[i]
            if entry.is_extension then
                executed = executed + 1
                if phase == "created" then
                    if not entry.ext_created then
                        entry.ext_created = true
                        entry.lifecycle_phase = 1
                        local fn = resolve_ext_fn(entry, "created")
                        if fn ~= nil then
                            run_entry_async(entry, fn, entry.ext_instance)
                        end
                    end
                elseif phase == "mounted" then
                    if entry.ext_enabled == false then
                        entry.ext_pending_mount = true
                    elseif not entry.ext_mounted then
                        entry.ext_pending_mount = false
                        entry.ext_mounted = true
                        entry.lifecycle_phase = 2
                        local queue = entry.when_mounted_queue
                        entry.when_mounted_queue = {}
                        for q = 1, #queue do
                            queue[q]()
                        end
                        local fn = resolve_ext_fn(entry, "mounted")
                        if fn ~= nil then
                            run_entry_async(entry, fn, entry.ext_instance)
                        end
                    end
                elseif phase == "ready" then
                    if entry.ext_enabled == false then
                        entry.ext_pending_ready = true
                    elseif not entry.ext_ready then
                        entry.ext_pending_ready = false
                        entry.lifecycle_phase = 3
                        entry.ext_ready = true
                        local fn = resolve_ext_fn(entry, "ready")
                        if fn ~= nil then
                            run_entry_async(entry, fn, entry.ext_instance)
                        end
                    end
                elseif phase == "destroy" then
                    if not entry.ext_destroyed then
                        entry.lifecycle_phase = 4
                        entry.ext_ready = false
                        entry.ext_destroyed = true
                        local fn = resolve_ext_fn(entry, "destroy")
                        if fn ~= nil then
                            run_entry_async(entry, fn, entry.ext_instance)
                        end
                    end
                end
            end
        end
        return executed
    end

    if event_name == "__shb_set_enabled__" then
        local entry = raw_type(payload.scriptId) == "string" and scripts[payload.scriptId] or nil
        if entry == nil or not entry.is_extension then
            return 0
        end
        set_extension_enabled(entry, payload.enabled == true, false)
        return 1
    end

    if event_name == "__shb_prop_changed__" then
        local entry = raw_type(payload.scriptId) == "string" and scripts[payload.scriptId] or nil
        if entry == nil or not entry.is_extension or raw_type(payload.name) ~= "string" then
            return 0
        end
        apply_extension_prop(entry, payload.name, payload.value, true)
        return 1
    end

    if event_name == "__shb_var_patch__" then
        if raw_type(payload.name) ~= "string" then
            return 0
        end
        for i = 1, #script_order do
            local entry = scripts[script_order[i]]
            if entry ~= nil then
                entry.project_state.variables[payload.name] = deep_copy_value(payload.value, 0)
            end
        end
        return 1
    end

    if event_name == "__shb_option_patch__" then
        local tid = raw_type(payload.targetId) == "string" and payload.targetId or normalized_target
        if tid == nil or tid == "" then
            return 0
        end
        local segs = normalize_path_segments(payload.path)
        local path_str = raw_concat(segs, ".")
        local executed = 0
        for i = 1, #script_order do
            local entry = scripts[script_order[i]]
            if entry ~= nil then
                local node = entry.scene_nodes[tid]
                if node ~= nil and #segs > 0 then
                    write_nested_option(node.options, segs, payload.value)
                end
                if entry.is_extension and entry.ext_enabled ~= false then
                    local by_node = entry.element_listeners[tid]
                    local listeners = by_node ~= nil and by_node["option-changed"] or nil
                    if listeners ~= nil and #listeners > 0 then
                        local watched = entry.watched_paths[tid]
                        local matched = false
                        if watched ~= nil then
                            for w = 1, #watched do
                                if paths_overlap(watched[w], segs) then
                                    matched = true
                                    break
                                end
                            end
                        end
                        if matched then
                            executed = executed + 1
                            local ev = {
                                type = "option-changed",
                                target = make_element_handle(entry.entry_holder, tid),
                                path = path_str,
                                paths = deep_copy_value(segs, 0),
                                value = deep_copy_value(payload.value, 0),
                                newValue = deep_copy_value(payload.value, 0),
                                oldValue = deep_copy_value(payload.oldValue, 0),
                            }
                            for l = 1, #listeners do
                                run_entry_async(entry, listeners[l], ev)
                            end
                        end
                    end
                end
            end
        end
        return executed
    end

    if event_name == "__shb_data_patch__" then
        local tid = raw_type(payload.targetId) == "string" and payload.targetId or normalized_target
        if tid == nil or tid == "" then
            return 0
        end
        local executed = 0
        for i = 1, #script_order do
            local entry = scripts[script_order[i]]
            if entry ~= nil then
                local node = entry.scene_nodes[tid]
                if node ~= nil and payload.fullData ~= nil then
                    node.full_data = deep_copy_value(payload.fullData, 0)
                end
                if entry.is_extension and entry.ext_enabled ~= false then
                    local by_node = entry.element_listeners[tid]
                    local listeners = by_node ~= nil and by_node["data-changed"] or nil
                    if listeners ~= nil and #listeners > 0 then
                        executed = executed + 1
                        local ev = {
                            type = "data-changed",
                            target = make_element_handle(entry.entry_holder, tid),
                            rows = deep_copy_value(payload.rows, 0),
                        }
                        for l = 1, #listeners do
                            run_entry_async(entry, listeners[l], ev)
                        end
                    end
                    for s = 1, #entry.data_changed_subs do
                        local sub = entry.data_changed_subs[s]
                        if sub.target_id == tid then
                            executed = executed + 1
                            if sub.field_handles ~= nil then
                                dispatch_merged_field_read(entry.entry_holder, sub.field_handles, sub.cb, sub.opts, true)
                            else
                                local f = send_script_rpc(entry, tid, "readData", {
                                    path = sub.path or {},
                                    options = sub.opts or {},
                                })
                                f:and_then(function(data)
                                    sub.cb(data)
                                end)
                            end
                        end
                    end
                end
            end
        end
        return executed
    end

    if event_name == "__shb_iframe_msg__" then
        local tid = raw_type(payload.targetId) == "string" and payload.targetId or normalized_target
        local executed = 0
        for i = 1, #script_order do
            local entry = scripts[script_order[i]]
            if entry ~= nil
                and entry.is_extension
                and entry.ext_enabled ~= false
                and #entry.iframe_listeners > 0
                and (tid == nil or tid == "" or entry.target_node_id == tid)
            then
                executed = executed + 1
                local ev = {
                    type = "message",
                    data = deep_copy_value(payload.data, 0),
                    origin = raw_tostring(payload.origin or ""),
                }
                for l = 1, #entry.iframe_listeners do
                    run_entry_async(entry, entry.iframe_listeners[l], ev)
                end
            end
        end
        return executed
    end

    if event_name == "__shb_element_event__" or event_name == "__shb_external_msg__" then
        local is_ext_msg = event_name == "__shb_external_msg__"
        local ev_name = is_ext_msg and "message" or raw_tostring(payload.eventName or "")
        local tid = raw_type(payload.targetId) == "string" and payload.targetId or normalized_target
        if ev_name == "" then
            return 0
        end
        local executed = 0
        for i = 1, #script_order do
            local entry = scripts[script_order[i]]
            if entry ~= nil and entry.is_extension and entry.ext_enabled ~= false then
                local lookup_tid = (tid ~= nil and tid ~= "") and tid or entry.target_node_id
                if lookup_tid ~= nil and lookup_tid ~= "" then
                    local by_node = entry.element_listeners[lookup_tid]
                    local listeners = by_node ~= nil and by_node[ev_name] or nil
                    if listeners ~= nil and #listeners > 0 then
                        executed = executed + 1
                        local ev = raw_type(payload.payload) == "table" and deep_copy_value(payload.payload, 0) or {}
                        ev.type = ev_name
                        ev.target = make_element_handle(entry.entry_holder, lookup_tid)
                        if payload.data ~= nil then
                            ev.data = deep_copy_value(payload.data, 0)
                        end
                        if payload.origin ~= nil then
                            ev.origin = raw_tostring(payload.origin)
                        end
                        if raw_type(payload.replyId) == "string" and payload.replyId ~= "" then
                            ev.source = make_message_source_handle(entry.entry_holder, payload.replyId, lookup_tid)
                        end
                        for l = 1, #listeners do
                            run_entry_async(entry, listeners[l], ev)
                        end
                    end
                end
            end
        end
        return executed
    end

    if event_name == "__shb_run_inline__" then
        local inline_code = raw_type(payload.code) == "string" and payload.code or ""
        if inline_code == "" then
            return 0
        end
        local tid = raw_type(payload.targetId) == "string" and payload.targetId or normalized_target or ""
        local inline_id = (raw_type(payload.inlineId) == "string" and payload.inlineId ~= "")
            and payload.inlineId
            or ("__inline_" .. next_rpc_id("action"))
        if scripts[inline_id] ~= nil then
            scripts[inline_id] = nil
        end
        if raw_str_sub(inline_code, 1, 1) == "\27" then
            host_api.emit_error(inline_id, 0, "sandbox: binary Lua bytecode is not permitted")
            return 0
        end
        local base_proj = {
            id = "",
            name = "",
            title = "",
            current_board_id = "",
            current_board_name = "",
            variables = {},
        }
        local base_nodes = {}
        for i = 1, #script_order do
            local existing = scripts[script_order[i]]
            if existing ~= nil then
                base_proj = deep_copy_value(existing.project_state or base_proj, 0)
                base_nodes = deep_copy_value(existing.scene_nodes or {}, 0)
                break
            end
        end
        if raw_type(payload.project) == "table" then
            local p = payload.project
            if raw_type(p.id) == "string" then base_proj.id = p.id end
            if raw_type(p.name) == "string" then base_proj.name = p.name end
            if raw_type(p.title) == "string" then base_proj.title = p.title end
            if raw_type(p.currentBoardId) == "string" then base_proj.current_board_id = p.currentBoardId end
            if raw_type(p.currentBoardName) == "string" then base_proj.current_board_name = p.currentBoardName end
            if raw_type(p.variables) == "table" then
                for vk, vv in raw_pairs(p.variables) do
                    base_proj.variables[vk] = deep_copy_value(vv, 0)
                end
            end
        end
        if raw_type(payload.nodes) == "table" then
            for nid, node in raw_pairs(payload.nodes) do
                if raw_type(node) == "table" then
                    base_nodes[nid] = {
                        id = node.id or nid,
                        key = node.key or nid,
                        name = node.name or "",
                        type = node.type or "",
                        visible = node.visible ~= false,
                        parent_id = node.parentId or "",
                        child_ids = raw_type(node.childIds) == "table" and node.childIds or {},
                        options = raw_type(node.options) == "table" and deep_copy_value(node.options, 0) or {},
                        full_data = node.fullData ~= nil and deep_copy_value(node.fullData, 0) or nil,
                    }
                end
            end
        end

        local env, ctx, entry_holder = create_script_env(inline_id, tid ~= "" and tid or nil)
        local entry = {
            id = inline_id,
            name = raw_type(payload.name) == "string" and payload.name or inline_id,
            target_node_id = tid ~= "" and tid or nil,
            enabled = true,
            is_extension = false,
            is_inline = true,
            env = env,
            ctx = ctx,
            entry_holder = entry_holder,
            exports = nil,
            project_state = base_proj,
            scene_nodes = base_nodes,
            watched_paths = {},
            element_listeners = {},
            iframe_listeners = {},
            data_changed_subs = {},
            when_mounted_queue = {},
            pending_rpcs = {},
            pending_rpc_count = 0,
            active_coroutines = {},
        }
        entry_holder.entry = entry
        entry.element = make_element_handle(entry_holder, tid)
        entry.project = make_project_handle(entry_holder)
        entry.iframe = make_iframe_handle(entry_holder)
        raw_rawset(env, "element", entry.element)
        raw_rawset(env, "project", entry.project)
        raw_rawset(env, "iframe", entry.iframe)
        raw_rawset(env, "event", deep_copy_value(payload.event or {}, 0))
        raw_rawset(env, "rule", deep_copy_value(payload.rule or {}, 0))
        raw_rawset(env, "self", freeze_table({
            element = entry.element,
            project = entry.project,
            iframe = entry.iframe,
        }, "self"))

        local clean_inline = raw_str_gsub(inline_code, "^\239\187\191", "")
        local chunk, syntax_err = raw_load(clean_inline, "@" .. inline_id, "t", env)
        local eval_as_expr = false
        if chunk == nil and payload.allowExpressionFallback == true then
            local expr_chunk = raw_load("return " .. clean_inline, "@" .. inline_id, "t", env)
            if expr_chunk ~= nil then
                chunk = expr_chunk
                eval_as_expr = true
            end
        end
        if chunk == nil then
            host_api.emit_error(inline_id, 0, safe_error_text(syntax_err))
            return 0
        end
        scripts[inline_id] = entry
        if eval_as_expr then
            run_entry_async(entry, function()
                local vals = raw_pack(chunk())
                if vals.n > 0 then
                    env.console.log(raw_unpack(vals, 1, vals.n))
                end
            end)
        else
            run_entry_async(entry, chunk)
        end
        if raw_next(entry.active_coroutines) == nil then
            scripts[inline_id] = nil
        end
        return 1
    end

    return 0
end

function runtime.unload_script(script_id)
    local entry = scripts[script_id]
    if entry == nil then
        return
    end
    if entry.is_extension and not entry.ext_destroyed then
        entry.ext_destroyed = true
        entry.ext_ready = false
        entry.lifecycle_phase = 4
        local destroy_fn = resolve_ext_fn(entry, "destroy")
        if destroy_fn ~= nil then
            run_in_protection(script_id, destroy_fn, entry.ext_instance)
        end
    end
    local on_destroy = resolve_callback(entry, "on_destroy")
    if on_destroy ~= nil then
        local ok, err, abort_kind = run_protected(on_destroy, entry.ctx)
        if not ok then
            host_api.emit_error(script_id, classify_error_kind(err, abort_kind), safe_error_text(err))
        end
    end
    if raw_type(entry.active_coroutines) == "table" then
        for co in raw_pairs(entry.active_coroutines) do
            raw_pcall(safe_coroutine_close, co)
        end
    end
    entry.pending_rpcs = {}
    entry.pending_rpc_count = 0
    entry.element_listeners = {}
    entry.iframe_listeners = {}
    entry.data_changed_subs = {}
    entry.when_mounted_queue = {}
    scripts[script_id] = nil
    local next_order = {}
    local idx = 0
    for i = 1, #script_order do
        if script_order[i] ~= script_id then
            idx = idx + 1
            next_order[idx] = script_order[i]
        end
    end
    script_order = next_order
end

function runtime.clear_scripts()
    for i = #script_order, 1, -1 do
        runtime.unload_script(script_order[i])
    end
    scripts = {}
    script_order = {}
end

function runtime.load_script(script_id, name, target_node_id, enabled, code)
    if scripts[script_id] ~= nil then
        runtime.unload_script(script_id)
    end
    if not enabled then
        return
    end
    local normalized_target = normalize_target_node_id(target_node_id)
    local env, ctx, entry_holder = create_script_env(script_id, normalized_target)
    local chunk, syntax_err = raw_load(code, "@" .. (name ~= "" and name or script_id), "t", env)
    if chunk == nil then
        host_api.emit_error(script_id, 0, safe_error_text(syntax_err))
        return
    end
    local ok, ret, abort_kind = run_protected(chunk)
    if not ok then
        host_api.emit_error(script_id, classify_error_kind(ret, abort_kind), safe_error_text(ret))
        return
    end
    local is_ext, ext_tbl = detect_extension_table(ret, env)
    local entry = {
        id = script_id,
        name = name,
        target_node_id = normalized_target,
        enabled = true,
        is_extension = is_ext,
        ext_instance = is_ext and ext_tbl or nil,
        ext_enabled = true,
        ext_created = false,
        ext_mounted = false,
        ext_pending_mount = false,
        ext_pending_ready = false,
        ext_ready = false,
        ext_destroyed = false,
        lifecycle_phase = 0,
        env = env,
        ctx = ctx,
        entry_holder = entry_holder,
        exports = raw_type(ret) == "table" and ret or nil,
        project_state = {
            id = "",
            name = "",
            title = "",
            current_board_id = "",
            current_board_name = "",
            variables = {},
        },
        scene_nodes = {},
        watched_paths = {},
        element_listeners = {},
        iframe_listeners = {},
        data_changed_subs = {},
        when_mounted_queue = {},
        pending_rpcs = {},
        pending_rpc_count = 0,
        active_coroutines = {},
    }
    entry_holder.entry = entry
    entry.element = make_element_handle(entry_holder, normalized_target or "")
    entry.project = make_project_handle(entry_holder)
    entry.iframe = make_iframe_handle(entry_holder)
    if is_ext then
        attach_extension_instance(entry)
    end
    scripts[script_id] = entry
    script_order[#script_order + 1] = script_id

    if is_ext then
        local created_fn = resolve_ext_fn(entry, "created")
        entry.ext_created = true
        entry.lifecycle_phase = 1
        if created_fn ~= nil then
            run_entry_async(entry, created_fn, entry.ext_instance)
        end
    end

    local on_init = resolve_callback(entry, "on_init")
    if on_init ~= nil then
        local init_ok, init_err, init_abort_kind = run_protected(on_init, ctx)
        if not init_ok then
            host_api.emit_error(script_id, classify_error_kind(init_err, init_abort_kind), safe_error_text(init_err))
        end
    end
end

function runtime.run_tick(tick_seq, dt_sec, elapsed_sec, telemetry_list, events_list)
    local frozen_telemetry = freeze_array(telemetry_list, freeze_telemetry_sample, "snapshot.telemetry_list")
    local frozen_events = freeze_array(events_list, freeze_event_record, "snapshot.events")
    local snapshot = make_lazy_snapshot(tick_seq, dt_sec, elapsed_sec, frozen_telemetry, frozen_events)
    local has_telemetry = #frozen_telemetry > 0
    local has_events = #frozen_events > 0
    local executed = 0

    for i = 1, #script_order do
        local sid = script_order[i]
        local entry = scripts[sid]
        if entry ~= nil and entry.enabled then
            local ran = false
            if has_telemetry then
                local on_tel = resolve_callback(entry, "on_telemetry")
                if on_tel ~= nil then
                    ran = true
                    local ok, err, abort_kind = run_protected(on_tel, frozen_telemetry, entry.ctx)
                    if not ok then
                        host_api.emit_error(sid, classify_error_kind(err, abort_kind), safe_error_text(err))
                    end
                end
            end

            if has_events then
                local on_ev = resolve_callback(entry, "on_event")
                if on_ev ~= nil then
                    for e = 1, #frozen_events do
                        local ev = frozen_events[e]
                        local ev_name = ev ~= nil and ev.name or nil
                        local is_internal = raw_type(ev_name) == "string" and raw_str_sub(ev_name, 1, 6) == "__shb_"
                        if not is_internal and (
                            entry.target_node_id == nil
                            or ev.target_node_id == nil
                            or entry.target_node_id == ev.target_node_id
                        ) then
                            ran = true
                            local ok, err, abort_kind = run_protected(on_ev, ev, entry.ctx)
                            if not ok then
                                host_api.emit_error(sid, classify_error_kind(err, abort_kind), safe_error_text(err))
                            end
                        end
                    end
                end
            end

            local on_tick = resolve_callback(entry, "on_tick")
            if on_tick ~= nil then
                ran = true
                local ok, err, abort_kind = run_protected(on_tick, snapshot, entry.ctx)
                if not ok then
                    host_api.emit_error(sid, classify_error_kind(err, abort_kind), safe_error_text(err))
                end
            end

            if entry.is_extension and entry.ext_enabled and entry.ext_ready then
                local update_fn = resolve_ext_fn(entry, "update")
                if update_fn ~= nil then
                    ran = true
                    local ok, err, abort_kind = run_protected(update_fn, entry.ext_instance, to_float(dt_sec, 0.0))
                    if not ok then
                        host_api.emit_error(sid, classify_error_kind(err, abort_kind), safe_error_text(err))
                    end
                end
            end

            if ran then
                executed = executed + 1
            end
        end
    end

    return executed
end

function runtime.dispatch_event(target_node_id, event_name, payload_json)
    local normalized_target = normalize_target_node_id(target_node_id)
    if raw_type(event_name) == "string" and raw_str_sub(event_name, 1, 6) == "__shb_" then
        return handle_internal_shb_event(normalized_target, event_name, payload_json)
    end
    local ev = freeze_table({
        target_node_id = normalized_target,
        name = event_name,
        payload = payload_json,
    }, "event")
    local executed = 0
    for i = 1, #script_order do
        local sid = script_order[i]
        local entry = scripts[sid]
        if entry ~= nil and entry.enabled then
            if entry.target_node_id == nil
                or normalized_target == nil
                or entry.target_node_id == normalized_target
            then
                local on_ev = resolve_callback(entry, "on_event")
                if on_ev ~= nil then
                    executed = executed + 1
                    local ok, err, abort_kind = run_protected(on_ev, ev, entry.ctx)
                    if not ok then
                        host_api.emit_error(sid, classify_error_kind(err, abort_kind), safe_error_text(err))
                    end
                end
            end
        end
    end
    return executed
end

return runtime
