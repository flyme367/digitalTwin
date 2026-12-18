//! Pure-Rust zero-dependency RFC 8259 JSON parser for GIS payloads (`tileset.json`, 3D Tiles
//! FeatureTable/BatchTable JSON, and `.geojson`).
//!
//! Strictly avoids `serde_json` and `unsafe` code, enforces UTF-8, `MAX_JSON_BYTES` (`32 MiB`),
//! and `MAX_JSON_DEPTH` (`64`), and returns descriptive `Result` errors without panicking.

/// Maximum JSON payload size accepted by [`parse_json`] (`32 MiB`).
pub const MAX_JSON_BYTES: usize = 32 * 1024 * 1024;
/// Maximum JSON nesting depth accepted by [`parse_json`].
pub const MAX_JSON_DEPTH: usize = 64;

/// Dynamic JSON value tree produced by [`parse_json`].
#[derive(Debug, Clone, PartialEq)]
pub enum JsonValue {
    /// JSON `null`.
    Null,
    /// JSON `true` or `false`.
    Bool(bool),
    /// JSON finite IEEE-754 number.
    Number(f64),
    /// JSON decoded UTF-8 string.
    String(String),
    /// Ordered JSON array.
    Array(Vec<JsonValue>),
    /// Ordered JSON object key/value pairs.
    Object(Vec<(String, JsonValue)>),
}

impl JsonValue {
    /// Returns `true` if this value is [`JsonValue::Null`].
    #[must_use]
    pub const fn is_null(&self) -> bool {
        matches!(self, Self::Null)
    }

    /// Returns the inner slice if this value is [`JsonValue::Object`].
    #[must_use]
    pub fn as_object(&self) -> Option<&[(String, JsonValue)]> {
        match self {
            Self::Object(entries) => Some(entries),
            _ => None,
        }
    }

    /// Looks up `key` inside a [`JsonValue::Object`], returning the last matching entry per RFC 8259.
    #[must_use]
    pub fn get(&self, key: &str) -> Option<&JsonValue> {
        let entries = self.as_object()?;
        entries
            .iter()
            .rev()
            .find_map(|(k, v)| (k == key).then_some(v))
    }

    /// Returns the inner slice if this value is [`JsonValue::Array`].
    #[must_use]
    pub fn as_array(&self) -> Option<&[JsonValue]> {
        match self {
            Self::Array(items) => Some(items),
            _ => None,
        }
    }

    /// Returns the inner string slice if this value is [`JsonValue::String`].
    #[must_use]
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    /// Returns a finite `f64` if this value is [`JsonValue::Number`].
    #[must_use]
    pub const fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Number(n) if n.is_finite() => Some(*n),
            _ => None,
        }
    }

    /// Returns an `i64` if this value is a finite [`JsonValue::Number`] within `i64` range.
    #[must_use]
    pub fn as_i64(&self) -> Option<i64> {
        let n = self.as_f64()?;
        if n >= i64::MIN as f64 && n <= i64::MAX as f64 && n.fract().abs() < 1e-9 {
            Some(n as i64)
        } else {
            None
        }
    }

    /// Returns a `usize` if this value is a non-negative integer [`JsonValue::Number`].
    #[must_use]
    pub fn as_usize(&self) -> Option<usize> {
        let i = self.as_i64()?;
        usize::try_from(i).ok()
    }

    /// Returns the inner boolean if this value is [`JsonValue::Bool`].
    #[must_use]
    pub const fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(b) => Some(*b),
            _ => None,
        }
    }
}

/// Parses raw JSON bytes (stripping an optional UTF-8 BOM) into a [`JsonValue`].
///
/// # Errors
/// Returns a descriptive error string if `bytes` exceeds [`MAX_JSON_BYTES`], is not valid UTF-8,
/// exceeds [`MAX_JSON_DEPTH`], contains invalid JSON syntax, or has trailing non-whitespace tokens.
pub fn parse_json(bytes: &[u8]) -> Result<JsonValue, String> {
    if bytes.len() > MAX_JSON_BYTES {
        return Err(format!(
            "JSON payload exceeds max byte limit ({} > {MAX_JSON_BYTES})",
            bytes.len()
        ));
    }
    let stripped = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let text =
        std::str::from_utf8(stripped).map_err(|err| format!("JSON is not valid UTF-8: {err}"))?;
    parse_json_str(text)
}

/// Parses a UTF-8 JSON string (stripping an optional leading U+FEFF BOM) into a [`JsonValue`].
///
/// # Errors
/// Returns a descriptive error string on syntax errors, non-finite numbers, or depth overflow.
pub fn parse_json_str(text: &str) -> Result<JsonValue, String> {
    if text.len() > MAX_JSON_BYTES {
        return Err(format!(
            "JSON text exceeds max byte limit ({} > {MAX_JSON_BYTES})",
            text.len()
        ));
    }
    let trimmed = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let mut parser = JsonParser {
        bytes: trimmed.as_bytes(),
        pos: 0,
    };
    parser.skip_ws();
    let value = parser.parse_value(0)?;
    parser.skip_ws();
    if parser.pos != parser.bytes.len() {
        return Err(format!(
            "unexpected trailing token at byte offset {}",
            parser.pos
        ));
    }
    Ok(value)
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn skip_ws(&mut self) {
        while let Some(&b) = self.bytes.get(self.pos) {
            if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn bump(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.pos += 1;
        Some(b)
    }

    fn parse_value(&mut self, depth: usize) -> Result<JsonValue, String> {
        if depth > MAX_JSON_DEPTH {
            return Err(format!("JSON nesting depth exceeded {MAX_JSON_DEPTH}"));
        }
        self.skip_ws();
        let Some(b) = self.peek() else {
            return Err(format!("unexpected end of JSON at offset {}", self.pos));
        };
        match b {
            b'{' => self.parse_object(depth + 1),
            b'[' => self.parse_array(depth + 1),
            b'"' => self.parse_string().map(JsonValue::String),
            b't' => self.parse_literal(b"true", JsonValue::Bool(true)),
            b'f' => self.parse_literal(b"false", JsonValue::Bool(false)),
            b'n' => self.parse_literal(b"null", JsonValue::Null),
            b'-' | b'0'..=b'9' => self.parse_number().map(JsonValue::Number),
            other => Err(format!(
                "unexpected byte 0x{other:02x} at offset {}",
                self.pos
            )),
        }
    }

    fn parse_literal(&mut self, expected: &[u8], out: JsonValue) -> Result<JsonValue, String> {
        let end = self.pos.saturating_add(expected.len());
        if self.bytes.get(self.pos..end) == Some(expected) {
            self.pos = end;
            Ok(out)
        } else {
            Err(format!("invalid literal at offset {}", self.pos))
        }
    }

    fn parse_object(&mut self, next_depth: usize) -> Result<JsonValue, String> {
        if next_depth > MAX_JSON_DEPTH {
            return Err(format!("JSON nesting depth exceeded {MAX_JSON_DEPTH}"));
        }
        self.pos += 1; // '{'
        self.skip_ws();
        let mut entries = Vec::new();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonValue::Object(entries));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(format!("expected object key string at offset {}", self.pos));
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.bump() != Some(b':') {
                return Err(format!("expected ':' after key at offset {}", self.pos));
            }
            let val = self.parse_value(next_depth)?;
            entries.push((key, val));
            self.skip_ws();
            match self.bump() {
                Some(b',') => continue,
                Some(b'}') => break,
                _ => {
                    return Err(format!(
                        "expected ',' or '}}' in object at offset {}",
                        self.pos
                    ));
                }
            }
        }
        Ok(JsonValue::Object(entries))
    }

    fn parse_array(&mut self, next_depth: usize) -> Result<JsonValue, String> {
        if next_depth > MAX_JSON_DEPTH {
            return Err(format!("JSON nesting depth exceeded {MAX_JSON_DEPTH}"));
        }
        self.pos += 1; // '['
        self.skip_ws();
        let mut items = Vec::new();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonValue::Array(items));
        }
        loop {
            let val = self.parse_value(next_depth)?;
            items.push(val);
            self.skip_ws();
            match self.bump() {
                Some(b',') => continue,
                Some(b']') => break,
                _ => {
                    return Err(format!(
                        "expected ',' or ']' in array at offset {}",
                        self.pos
                    ));
                }
            }
        }
        Ok(JsonValue::Array(items))
    }

    fn parse_string(&mut self) -> Result<String, String> {
        if self.bump() != Some(b'"') {
            return Err(format!("expected '\"' at offset {}", self.pos));
        }
        let mut out = String::new();
        let mut chunk_start = self.pos;
        while let Some(&b) = self.bytes.get(self.pos) {
            if b == b'"' {
                if let Ok(slice) = std::str::from_utf8(&self.bytes[chunk_start..self.pos]) {
                    out.push_str(slice);
                }
                self.pos += 1;
                return Ok(out);
            }
            if b < 0x20 {
                return Err(format!(
                    "unescaped control byte 0x{b:02x} in string at offset {}",
                    self.pos
                ));
            }
            if b == b'\\' {
                if let Ok(slice) = std::str::from_utf8(&self.bytes[chunk_start..self.pos]) {
                    out.push_str(slice);
                }
                self.pos += 1;
                let esc = self
                    .bump()
                    .ok_or_else(|| "unterminated string escape".to_owned())?;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000C}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let code = self.parse_hex_u16()?;
                        if (0xD800..=0xDBFF).contains(&code) {
                            if self.bytes.get(self.pos..self.pos + 2) != Some(b"\\u") {
                                return Err(format!(
                                    "missing low surrogate after 0x{code:04x} at offset {}",
                                    self.pos
                                ));
                            }
                            self.pos += 2;
                            let low = self.parse_hex_u16()?;
                            if !(0xDC00..=0xDFFF).contains(&low) {
                                return Err(format!(
                                    "invalid low surrogate 0x{low:04x} at offset {}",
                                    self.pos
                                ));
                            }
                            let cp = 0x1_0000
                                + (((u32::from(code) - 0xD800) << 10) | (u32::from(low) - 0xDC00));
                            let ch = char::from_u32(cp).ok_or_else(|| {
                                format!("invalid Unicode scalar 0x{cp:x} from surrogate pair")
                            })?;
                            out.push(ch);
                        } else if (0xDC00..=0xDFFF).contains(&code) {
                            return Err(format!(
                                "unpaired low surrogate 0x{code:04x} at offset {}",
                                self.pos
                            ));
                        } else {
                            let ch = char::from_u32(u32::from(code))
                                .ok_or_else(|| format!("invalid Unicode scalar 0x{code:04x}"))?;
                            out.push(ch);
                        }
                    }
                    other => {
                        return Err(format!(
                            "invalid escape '\\{}' at offset {}",
                            other as char, self.pos
                        ));
                    }
                }
                chunk_start = self.pos;
            } else {
                self.pos += 1;
            }
        }
        Err("unterminated JSON string".to_owned())
    }

    fn parse_hex_u16(&mut self) -> Result<u16, String> {
        let end = self.pos.saturating_add(4);
        let hex = self
            .bytes
            .get(self.pos..end)
            .ok_or_else(|| format!("truncated \\u escape at offset {}", self.pos))?;
        let s = std::str::from_utf8(hex).map_err(|_| "invalid hex escape".to_owned())?;
        let val = u16::from_str_radix(s, 16)
            .map_err(|_| format!("invalid \\uXXXX hex '{s}' at offset {}", self.pos))?;
        self.pos = end;
        Ok(val)
    }

    fn parse_number(&mut self) -> Result<f64, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => {
                self.pos += 1;
                if matches!(self.peek(), Some(b'0'..=b'9')) {
                    return Err(format!("leading zero in JSON number at offset {start}"));
                }
            }
            Some(b'1'..=b'9') => {
                self.pos += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(format!("invalid JSON number at offset {start}")),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(format!("expected fractional digits at offset {}", self.pos));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(format!("expected exponent digits at offset {}", self.pos));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let num_str = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "invalid UTF-8 in number".to_owned())?;
        let parsed: f64 = num_str
            .parse()
            .map_err(|err| format!("failed parsing number '{num_str}': {err}"))?;
        if !parsed.is_finite() {
            return Err(format!("non-finite JSON number '{num_str}'"));
        }
        Ok(parsed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_objects_arrays_numbers_and_unicode_surrogates() {
        let input = b"\xEF\xBB\xBF{
            \"name\": \"\\u5c71\\u6d77\\u9cb8 \\ud83d\\uddfa\",
            \"error\": 32.5,
            \"exp\": -1.25e2,
            \"ok\": true,
            \"empty\": null,
            \"arr\": [1, 2, 3.5]
        }";
        let val = parse_json(input).expect("valid BOM JSON");
        assert_eq!(
            val.get("name").and_then(JsonValue::as_str),
            Some("山海鲸 🗺")
        );
        assert_eq!(val.get("error").and_then(JsonValue::as_f64), Some(32.5));
        assert_eq!(val.get("exp").and_then(JsonValue::as_f64), Some(-125.0));
        assert_eq!(val.get("ok").and_then(JsonValue::as_bool), Some(true));
        assert!(val.get("empty").is_some_and(JsonValue::is_null));
        assert_eq!(
            val.get("arr").and_then(JsonValue::as_array).map(<[_]>::len),
            Some(3)
        );
    }

    #[test]
    fn rejects_excessive_depth_trailing_tokens_and_leading_zeroes() {
        let too_deep = "[".repeat(MAX_JSON_DEPTH + 1) + &"]".repeat(MAX_JSON_DEPTH + 1);
        assert!(parse_json_str(&too_deep).is_err());

        assert!(parse_json_str("{\"a\": 1} extra").is_err());
        assert!(parse_json_str("01").is_err());
        assert!(parse_json_str("{\"a\": \"\\uD800\"}").is_err());
        assert!(parse_json_str("").is_err());
    }
}
