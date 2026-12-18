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

-- Weak-keyed registry of all read-only proxy tables so `rawset` cannot bypass `__newindex`.
local frozen_tables = raw_setmetatable({}, { __mode = "k" })

-- Helper: creates a read-only proxy view over a table so scripts cannot mutate shared libraries
-- or snapshot data (even via `rawset` or `setmetatable`).
local function freeze_table(src, label)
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

local function encode_json_value(v, depth)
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
        if depth >= 8 then
            return '"[max-depth]"'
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
                parts[i] = encode_json_value(v[i], depth + 1)
            end
            return "[" .. raw_concat(parts, ",") .. "]"
        end
        local parts = {}
        local idx = 0
        for k, val in raw_pairs(v) do
            if raw_type(k) == "string" or raw_type(k) == "number" then
                idx = idx + 1
                parts[idx] = escape_json_string(raw_tostring(k)) .. ":" .. encode_json_value(val, depth + 1)
            end
        end
        return "{" .. raw_concat(parts, ",") .. "}"
    end
    return escape_json_string(raw_tostring(v))
end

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
        ok, a = raw_pcall(fn, ...)
        raw_debug_sethook()
        active_lua_hook = nil
        recorded_abort_kind = lua_hook_abort_kind
        lua_hook_aborted = false
        lua_hook_abort_kind = 0
    else
        ok, a = raw_pcall(fn, ...)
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

local function make_twin_api(script_id, target_node_id, state_table)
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
        local payload_str
        if payload == nil then
            payload_str = "{}"
        elseif raw_type(payload) == "string" then
            payload_str = payload
        else
            payload_str = encode_json_value(payload, 0)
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

    return freeze_table(raw_twin, "twin")
end

local function create_script_env(script_id, target_node_id)
    local state_table = {}
    local twin_api = make_twin_api(script_id, target_node_id, state_table)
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

    return env, ctx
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

function runtime.unload_script(script_id)
    local entry = scripts[script_id]
    if entry == nil then
        return
    end
    local on_destroy = resolve_callback(entry, "on_destroy")
    if on_destroy ~= nil then
        local ok, err, abort_kind = run_protected(on_destroy, entry.ctx)
        if not ok then
            host_api.emit_error(script_id, classify_error_kind(err, abort_kind), safe_error_text(err))
        end
    end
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
    local env, ctx = create_script_env(script_id, normalized_target)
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
    local entry = {
        id = script_id,
        name = name,
        target_node_id = normalized_target,
        enabled = true,
        env = env,
        ctx = ctx,
        exports = raw_type(ret) == "table" and ret or nil,
    }
    scripts[script_id] = entry
    script_order[#script_order + 1] = script_id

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
                        if entry.target_node_id == nil
                            or ev.target_node_id == nil
                            or entry.target_node_id == ev.target_node_id
                        then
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

            if ran then
                executed = executed + 1
            end
        end
    end

    return executed
end

function runtime.dispatch_event(target_node_id, event_name, payload_json)
    local normalized_target = normalize_target_node_id(target_node_id)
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
