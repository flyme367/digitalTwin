//! Bounded, zero-DOM sandboxed JavaScript subset evaluator for API `preScript` and `postScript`
//! execution inside server-side `/publish/` vault collectors (`DEF-DATA-08`).
//!
//! Runs strictly on vault credentials in-process without network, filesystem, or OS access,
//! enforced by hard step and call-depth budgets to prevent infinite loops or stack overflow.

use std::collections::{BTreeMap, HashMap};

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use md5::Digest as _;
use ring::hmac;
use serde_json::{Map as JsonMap, Number, Value};
use sha2::{Sha256, Sha512};

const MAX_STEPS: usize = 20_000;
const MAX_DEPTH: usize = 48;
const MAX_SCRIPT_BYTES: usize = 64 * 1024;
const MAX_STRING_BYTES: usize = 256 * 1024;
const MAX_ARRAY_LEN: usize = 10_000;
const MAX_OBJECT_KEYS: usize = 2_000;
const MAX_TOTAL_ALLOC_UNITS: usize = 1_000_000;

#[derive(Clone, Debug)]
pub(crate) struct PreScriptContext {
    pub(crate) url: String,
    pub(crate) method: String,
    pub(crate) headers: HashMap<String, String>,
    pub(crate) query: HashMap<String, String>,
    pub(crate) body: Option<Value>,
    pub(crate) variables: HashMap<String, String>,
}

#[derive(Clone, Debug)]
pub(crate) struct PostScriptInput {
    pub(crate) status: u16,
    pub(crate) headers: HashMap<String, String>,
    pub(crate) body_text: String,
    pub(crate) body_json: Option<Value>,
    pub(crate) variables: HashMap<String, String>,
}

#[derive(Clone, Debug)]
pub(crate) struct PostScriptOutput {
    pub(crate) transformed_payload: Option<Value>,
}

pub(crate) fn run_api_pre_script(
    script: &str,
    mut ctx: PreScriptContext,
) -> Result<PreScriptContext, String> {
    let trimmed = script.trim();
    if trimmed.is_empty() {
        return Ok(ctx);
    }
    if trimmed.len() > MAX_SCRIPT_BYTES {
        return Err("script exceeds maximum allowed size".to_owned());
    }
    let stmts = parse_script(trimmed)?;
    let mut vm = Vm::new_pre(ctx.clone());
    let _ = vm.exec_block(&stmts, 0)?;
    ctx.url = vm.req_url;
    ctx.method = vm.req_method;
    ctx.headers = vm.req_headers;
    ctx.query = vm.req_query;
    ctx.body = vm.req_body;
    ctx.variables = vm.variables;
    Ok(ctx)
}

pub(crate) fn run_api_post_script(
    script: &str,
    input: PostScriptInput,
) -> Result<PostScriptOutput, String> {
    let trimmed = script.trim();
    if trimmed.is_empty() {
        return Ok(PostScriptOutput {
            transformed_payload: None,
        });
    }
    if trimmed.len() > MAX_SCRIPT_BYTES {
        return Err("script exceeds maximum allowed size".to_owned());
    }
    let stmts = parse_script(trimmed)?;
    let mut vm = Vm::new_post(input);
    let ret = vm.exec_block(&stmts, 0)?;
    let transformed_payload = match ret {
        ControlFlow::Return(val) if !matches!(val, JsVal::Undefined) => Some(val.into_json()),
        _ => None,
    };
    Ok(PostScriptOutput {
        transformed_payload,
    })
}

// =============================================================================
// Lexer
// =============================================================================

#[derive(Clone, Debug, PartialEq)]
enum Token {
    Ident(String),
    Number(f64),
    Str(String),
    Template(Vec<TemplatePart>),
    LParen,
    RParen,
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    Dot,
    OptDot,
    Comma,
    Colon,
    Semi,
    Question,
    Nullish,
    Arrow,
    Spread,
    Assign,
    PlusAssign,
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    EqEq,
    EqEqEq,
    NotEq,
    NotEqEq,
    Lt,
    Le,
    Gt,
    Ge,
    AndAnd,
    OrOr,
    Bang,
    Eof,
}

#[derive(Clone, Debug, PartialEq)]
enum TemplatePart {
    Lit(String),
    Expr(String),
}

fn tokenize(src: &str) -> Result<Vec<Token>, String> {
    let bytes = src.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        // Line comment
        if b == b'/' && bytes.get(i + 1) == Some(&b'/') {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        // Block comment
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            i += 2;
            let mut closed = false;
            while i + 1 < bytes.len() {
                if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    i += 2;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err("unclosed block comment in script".to_owned());
            }
            continue;
        }
        // String literal
        if b == b'\'' || b == b'"' {
            let quote = b;
            i += 1;
            let mut out = String::new();
            let mut closed = false;
            while i < bytes.len() {
                let c = bytes[i];
                if c == b'\\' && i + 1 < bytes.len() {
                    i += 1;
                    match bytes[i] {
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'\\' => out.push('\\'),
                        b'\'' => out.push('\''),
                        b'"' => out.push('"'),
                        b'u' if i + 4 < bytes.len() => {
                            if let Some(hex_str) = src.get(i + 1..i + 5)
                                && let Ok(code) = u32::from_str_radix(hex_str, 16)
                                && let Some(ch) = char::from_u32(code)
                            {
                                out.push(ch);
                                i += 5;
                                continue;
                            }
                            out.push('u');
                        }
                        b'x' if i + 2 < bytes.len() => {
                            if let Some(hex_str) = src.get(i + 1..i + 3)
                                && let Ok(code) = u32::from_str_radix(hex_str, 16)
                                && let Some(ch) = char::from_u32(code)
                            {
                                out.push(ch);
                                i += 3;
                                continue;
                            }
                            out.push('x');
                        }
                        _ => {
                            if let Some(ch) = src[i..].chars().next() {
                                out.push(ch);
                                i += ch.len_utf8();
                                continue;
                            }
                        }
                    }
                    i += 1;
                    continue;
                }
                if c == quote {
                    i += 1;
                    closed = true;
                    break;
                }
                if let Some(ch) = src[i..].chars().next() {
                    out.push(ch);
                    i += ch.len_utf8();
                } else {
                    i += 1;
                }
            }
            if !closed {
                return Err("unclosed string literal in script".to_owned());
            }
            tokens.push(Token::Str(out));
            continue;
        }
        // Template literal
        if b == b'`' {
            i += 1;
            let mut parts = Vec::new();
            let mut lit = String::new();
            let mut closed = false;
            while i < bytes.len() {
                let c = bytes[i];
                if c == b'\\' && i + 1 < bytes.len() {
                    i += 1;
                    match bytes[i] {
                        b'n' => lit.push('\n'),
                        b'r' => lit.push('\r'),
                        b't' => lit.push('\t'),
                        b'`' => lit.push('`'),
                        b'$' => lit.push('$'),
                        b'\\' => lit.push('\\'),
                        _ => {
                            if let Some(ch) = src[i..].chars().next() {
                                lit.push(ch);
                                i += ch.len_utf8();
                                continue;
                            }
                        }
                    }
                    i += 1;
                    continue;
                }
                if c == b'`' {
                    i += 1;
                    closed = true;
                    break;
                }
                if c == b'$' && bytes.get(i + 1) == Some(&b'{') {
                    if !lit.is_empty() {
                        parts.push(TemplatePart::Lit(std::mem::take(&mut lit)));
                    }
                    i += 2;
                    let expr_start = i;
                    let mut depth = 1usize;
                    while i < bytes.len() && depth > 0 {
                        match bytes[i] {
                            b'{' => {
                                depth += 1;
                                i += 1;
                            }
                            b'}' => {
                                depth -= 1;
                                if depth > 0 {
                                    i += 1;
                                }
                            }
                            b'\'' | b'"' | b'`' => {
                                let q = bytes[i];
                                i += 1;
                                while i < bytes.len() && bytes[i] != q {
                                    if bytes[i] == b'\\' {
                                        i += 1;
                                        if i < bytes.len()
                                            && let Some(ch) = src[i..].chars().next()
                                        {
                                            i += ch.len_utf8();
                                        }
                                        continue;
                                    }
                                    if let Some(ch) = src[i..].chars().next() {
                                        i += ch.len_utf8();
                                    } else {
                                        i += 1;
                                    }
                                }
                                if i < bytes.len() {
                                    i += 1;
                                }
                            }
                            _ => {
                                if let Some(ch) = src[i..].chars().next() {
                                    i += ch.len_utf8();
                                } else {
                                    i += 1;
                                }
                            }
                        }
                    }
                    if depth != 0 || i > bytes.len() || !src.is_char_boundary(i) {
                        return Err("unclosed template expression in script".to_owned());
                    }
                    parts.push(TemplatePart::Expr(src[expr_start..i].to_owned()));
                    i += 1; // skip '}'
                    continue;
                }
                if let Some(ch) = src[i..].chars().next() {
                    lit.push(ch);
                    i += ch.len_utf8();
                } else {
                    i += 1;
                }
            }
            if !closed {
                return Err("unclosed template literal in script".to_owned());
            }
            if !lit.is_empty() {
                parts.push(TemplatePart::Lit(lit));
            }
            tokens.push(Token::Template(parts));
            continue;
        }
        // Numbers
        if b.is_ascii_digit() {
            let start = i;
            i += 1;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
                i += 1;
            }
            let num: f64 = src[start..i]
                .parse()
                .map_err(|_| format!("invalid number literal '{}'", &src[start..i]))?;
            tokens.push(Token::Number(num));
            continue;
        }
        // Identifiers
        if b.is_ascii_alphabetic() || b == b'_' || b == b'$' {
            let start = i;
            i += 1;
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'$')
            {
                i += 1;
            }
            tokens.push(Token::Ident(src[start..i].to_owned()));
            continue;
        }
        // Multi-char operators
        let two = bytes.get(i..i + 2);
        let three = bytes.get(i..i + 3);
        if three == Some(b"===") {
            tokens.push(Token::EqEqEq);
            i += 3;
            continue;
        }
        if three == Some(b"!==") {
            tokens.push(Token::NotEqEq);
            i += 3;
            continue;
        }
        if three == Some(b"...") {
            tokens.push(Token::Spread);
            i += 3;
            continue;
        }
        match two {
            Some(b"=>") => {
                tokens.push(Token::Arrow);
                i += 2;
                continue;
            }
            Some(b"==") => {
                tokens.push(Token::EqEq);
                i += 2;
                continue;
            }
            Some(b"!=") => {
                tokens.push(Token::NotEq);
                i += 2;
                continue;
            }
            Some(b"<=") => {
                tokens.push(Token::Le);
                i += 2;
                continue;
            }
            Some(b">=") => {
                tokens.push(Token::Ge);
                i += 2;
                continue;
            }
            Some(b"&&") => {
                tokens.push(Token::AndAnd);
                i += 2;
                continue;
            }
            Some(b"||") => {
                tokens.push(Token::OrOr);
                i += 2;
                continue;
            }
            Some(b"??") => {
                tokens.push(Token::Nullish);
                i += 2;
                continue;
            }
            Some(b"?.") => {
                tokens.push(Token::OptDot);
                i += 2;
                continue;
            }
            Some(b"+=") => {
                tokens.push(Token::PlusAssign);
                i += 2;
                continue;
            }
            _ => {}
        }
        let tok = match b {
            b'(' => Token::LParen,
            b')' => Token::RParen,
            b'{' => Token::LBrace,
            b'}' => Token::RBrace,
            b'[' => Token::LBracket,
            b']' => Token::RBracket,
            b'.' => Token::Dot,
            b',' => Token::Comma,
            b':' => Token::Colon,
            b';' => Token::Semi,
            b'?' => Token::Question,
            b'=' => Token::Assign,
            b'+' => Token::Plus,
            b'-' => Token::Minus,
            b'*' => Token::Star,
            b'/' => Token::Slash,
            b'%' => Token::Percent,
            b'<' => Token::Lt,
            b'>' => Token::Gt,
            b'!' => Token::Bang,
            _ => return Err(format!("unexpected character '{}' in script", b as char)),
        };
        tokens.push(tok);
        i += 1;
    }

    tokens.push(Token::Eof);
    Ok(tokens)
}

// =============================================================================
// AST & Parser
// =============================================================================

#[derive(Clone, Debug)]
enum Stmt {
    VarDecl {
        name: String,
        init: Option<Expr>,
    },
    Expr(Expr),
    Return(Option<Expr>),
    If {
        cond: Expr,
        then_branch: Vec<Stmt>,
        else_branch: Option<Vec<Stmt>>,
    },
    ForOf {
        var_name: String,
        iterable: Expr,
        body: Vec<Stmt>,
    },
    Block(Vec<Stmt>),
}

#[derive(Clone, Debug)]
enum Expr {
    Null,
    Undefined,
    Bool(bool),
    Number(f64),
    Str(String),
    Template(Vec<ParsedTemplatePart>),
    Ident(String),
    Array(Vec<ArrayItem>),
    Object(Vec<ObjectEntry>),
    Member {
        object: Box<Expr>,
        prop: String,
        optional: bool,
    },
    Index {
        object: Box<Expr>,
        index: Box<Expr>,
        optional: bool,
    },
    Call {
        callee: Box<Expr>,
        args: Vec<Expr>,
    },
    Assign {
        target: Box<Expr>,
        value: Box<Expr>,
        plus_assign: bool,
    },
    Unary {
        op: UnaryOp,
        expr: Box<Expr>,
    },
    Binary {
        op: BinOp,
        left: Box<Expr>,
        right: Box<Expr>,
    },
    Ternary {
        cond: Box<Expr>,
        then_expr: Box<Expr>,
        else_expr: Box<Expr>,
    },
    Arrow {
        params: Vec<String>,
        body: ArrowBody,
    },
}

#[derive(Clone, Debug)]
enum ParsedTemplatePart {
    Lit(String),
    Expr(Expr),
}

#[derive(Clone, Debug)]
enum ArrayItem {
    Expr(Expr),
    Spread(Expr),
}

#[derive(Clone, Debug)]
enum ObjectEntry {
    Prop(String, Expr),
    Spread(Expr),
}

#[derive(Clone, Copy, Debug)]
enum UnaryOp {
    Not,
    Neg,
    Typeof,
}

#[derive(Clone, Copy, Debug)]
enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Eq,
    StrictEq,
    Neq,
    StrictNeq,
    Lt,
    Le,
    Gt,
    Ge,
    And,
    Or,
    Nullish,
}

#[derive(Clone, Debug)]
enum ArrowBody {
    Expr(Box<Expr>),
    Block(Vec<Stmt>),
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

fn parse_script(src: &str) -> Result<Vec<Stmt>, String> {
    let tokens = tokenize(src)?;
    let mut parser = Parser { tokens, pos: 0 };
    let mut stmts = Vec::new();
    while !matches!(parser.peek(), Token::Eof) {
        if matches!(parser.peek(), Token::Semi) {
            parser.pos += 1;
            continue;
        }
        stmts.push(parser.parse_stmt(0)?);
    }
    Ok(stmts)
}

impl Parser {
    fn peek(&self) -> &Token {
        self.tokens.get(self.pos).unwrap_or(&Token::Eof)
    }

    fn peek_at(&self, offset: usize) -> &Token {
        self.tokens.get(self.pos + offset).unwrap_or(&Token::Eof)
    }

    fn advance(&mut self) -> Token {
        let tok = self.peek().clone();
        if self.pos < self.tokens.len() {
            self.pos += 1;
        }
        tok
    }

    fn expect(&mut self, expected: &Token) -> Result<(), String> {
        if self.peek() == expected {
            self.pos += 1;
            Ok(())
        } else {
            Err(format!("expected {expected:?}, got {:?}", self.peek()))
        }
    }

    fn consume_semi(&mut self) {
        if matches!(self.peek(), Token::Semi) {
            self.pos += 1;
        }
    }

    fn parse_block(&mut self, depth: usize) -> Result<Vec<Stmt>, String> {
        if depth > MAX_DEPTH {
            return Err("script nesting depth exceeded".to_owned());
        }
        self.expect(&Token::LBrace)?;
        let mut stmts = Vec::new();
        while !matches!(self.peek(), Token::RBrace | Token::Eof) {
            if matches!(self.peek(), Token::Semi) {
                self.pos += 1;
                continue;
            }
            stmts.push(self.parse_stmt(depth + 1)?);
        }
        self.expect(&Token::RBrace)?;
        Ok(stmts)
    }

    fn parse_stmt(&mut self, depth: usize) -> Result<Stmt, String> {
        if depth > MAX_DEPTH {
            return Err("script nesting depth exceeded".to_owned());
        }
        match self.peek() {
            Token::LBrace => Ok(Stmt::Block(self.parse_block(depth + 1)?)),
            Token::Ident(kw) if matches!(kw.as_str(), "const" | "let" | "var") => {
                self.pos += 1;
                let Token::Ident(name) = self.advance() else {
                    return Err("expected variable name".to_owned());
                };
                let init = if matches!(self.peek(), Token::Assign) {
                    self.pos += 1;
                    Some(self.parse_expr(depth + 1)?)
                } else {
                    None
                };
                self.consume_semi();
                Ok(Stmt::VarDecl { name, init })
            }
            Token::Ident(kw) if kw == "return" => {
                self.pos += 1;
                if matches!(self.peek(), Token::Semi | Token::RBrace | Token::Eof) {
                    self.consume_semi();
                    return Ok(Stmt::Return(None));
                }
                let expr = self.parse_expr(depth + 1)?;
                self.consume_semi();
                Ok(Stmt::Return(Some(expr)))
            }
            Token::Ident(kw) if kw == "if" => {
                self.pos += 1;
                self.expect(&Token::LParen)?;
                let cond = self.parse_expr(depth + 1)?;
                self.expect(&Token::RParen)?;
                let then_branch = if matches!(self.peek(), Token::LBrace) {
                    self.parse_block(depth + 1)?
                } else {
                    vec![self.parse_stmt(depth + 1)?]
                };
                let else_branch = if matches!(self.peek(), Token::Ident(k) if k == "else") {
                    self.pos += 1;
                    if matches!(self.peek(), Token::LBrace) {
                        Some(self.parse_block(depth + 1)?)
                    } else {
                        Some(vec![self.parse_stmt(depth + 1)?])
                    }
                } else {
                    None
                };
                Ok(Stmt::If {
                    cond,
                    then_branch,
                    else_branch,
                })
            }
            Token::Ident(kw) if kw == "for" => {
                self.pos += 1;
                self.expect(&Token::LParen)?;
                if matches!(self.peek(), Token::Ident(k) if matches!(k.as_str(), "const" | "let" | "var"))
                {
                    self.pos += 1;
                }
                let Token::Ident(var_name) = self.advance() else {
                    return Err("expected loop variable in for..of".to_owned());
                };
                match self.advance() {
                    Token::Ident(ref k) if k == "of" => {}
                    other => {
                        return Err(format!("only for..of loops are supported, got {other:?}"));
                    }
                }
                let iterable = self.parse_expr(depth + 1)?;
                self.expect(&Token::RParen)?;
                let body = if matches!(self.peek(), Token::LBrace) {
                    self.parse_block(depth + 1)?
                } else {
                    vec![self.parse_stmt(depth + 1)?]
                };
                Ok(Stmt::ForOf {
                    var_name,
                    iterable,
                    body,
                })
            }
            _ => {
                let expr = self.parse_expr(depth + 1)?;
                self.consume_semi();
                Ok(Stmt::Expr(expr))
            }
        }
    }

    fn parse_expr(&mut self, depth: usize) -> Result<Expr, String> {
        self.parse_assign(depth)
    }

    fn try_parse_arrow(&mut self, depth: usize) -> Result<Option<Expr>, String> {
        let saved = self.pos;
        // Single ident arrow: `x => ...`
        if let Token::Ident(param) = self.peek().clone()
            && matches!(self.peek_at(1), Token::Arrow)
        {
            self.pos += 2;
            let body = if matches!(self.peek(), Token::LBrace) {
                ArrowBody::Block(self.parse_block(depth + 1)?)
            } else {
                ArrowBody::Expr(Box::new(self.parse_expr(depth + 1)?))
            };
            return Ok(Some(Expr::Arrow {
                params: vec![param],
                body,
            }));
        }
        // Parenthesized param list: `() => ...`, `(a, b) => ...`
        if matches!(self.peek(), Token::LParen) {
            let mut cursor = self.pos + 1;
            let mut params = Vec::new();
            let mut ok = true;
            if !matches!(self.tokens.get(cursor), Some(Token::RParen)) {
                loop {
                    match self.tokens.get(cursor) {
                        Some(Token::Ident(name)) => {
                            params.push(name.clone());
                            cursor += 1;
                        }
                        _ => {
                            ok = false;
                            break;
                        }
                    }
                    match self.tokens.get(cursor) {
                        Some(Token::Comma) => cursor += 1,
                        Some(Token::RParen) => break,
                        _ => {
                            ok = false;
                            break;
                        }
                    }
                }
            }
            if ok
                && matches!(self.tokens.get(cursor), Some(Token::RParen))
                && matches!(self.tokens.get(cursor + 1), Some(Token::Arrow))
            {
                self.pos = cursor + 2;
                let body = if matches!(self.peek(), Token::LBrace) {
                    ArrowBody::Block(self.parse_block(depth + 1)?)
                } else {
                    ArrowBody::Expr(Box::new(self.parse_expr(depth + 1)?))
                };
                return Ok(Some(Expr::Arrow { params, body }));
            }
        }
        self.pos = saved;
        Ok(None)
    }

    fn parse_assign(&mut self, depth: usize) -> Result<Expr, String> {
        if depth > MAX_DEPTH {
            return Err("expression nesting depth exceeded".to_owned());
        }
        if let Some(arrow) = self.try_parse_arrow(depth)? {
            return Ok(arrow);
        }
        let left = self.parse_ternary(depth)?;
        if matches!(self.peek(), Token::Assign | Token::PlusAssign) {
            let plus_assign = matches!(self.advance(), Token::PlusAssign);
            let right = self.parse_assign(depth + 1)?;
            return Ok(Expr::Assign {
                target: Box::new(left),
                value: Box::new(right),
                plus_assign,
            });
        }
        Ok(left)
    }

    fn parse_ternary(&mut self, depth: usize) -> Result<Expr, String> {
        if depth > MAX_DEPTH {
            return Err("expression nesting depth exceeded".to_owned());
        }
        let cond = self.parse_nullish(depth)?;
        if matches!(self.peek(), Token::Question) {
            self.pos += 1;
            let then_expr = self.parse_expr(depth + 1)?;
            self.expect(&Token::Colon)?;
            let else_expr = self.parse_expr(depth + 1)?;
            return Ok(Expr::Ternary {
                cond: Box::new(cond),
                then_expr: Box::new(then_expr),
                else_expr: Box::new(else_expr),
            });
        }
        Ok(cond)
    }

    fn parse_nullish(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_or(depth)?;
        while matches!(self.peek(), Token::Nullish) {
            self.pos += 1;
            let right = self.parse_or(depth)?;
            left = Expr::Binary {
                op: BinOp::Nullish,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_or(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_and(depth)?;
        while matches!(self.peek(), Token::OrOr) {
            self.pos += 1;
            let right = self.parse_and(depth)?;
            left = Expr::Binary {
                op: BinOp::Or,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_and(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_equality(depth)?;
        while matches!(self.peek(), Token::AndAnd) {
            self.pos += 1;
            let right = self.parse_equality(depth)?;
            left = Expr::Binary {
                op: BinOp::And,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_equality(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_comparison(depth)?;
        loop {
            let op = match self.peek() {
                Token::EqEq => BinOp::Eq,
                Token::EqEqEq => BinOp::StrictEq,
                Token::NotEq => BinOp::Neq,
                Token::NotEqEq => BinOp::StrictNeq,
                _ => break,
            };
            self.pos += 1;
            let right = self.parse_comparison(depth)?;
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_comparison(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_additive(depth)?;
        loop {
            let op = match self.peek() {
                Token::Lt => BinOp::Lt,
                Token::Le => BinOp::Le,
                Token::Gt => BinOp::Gt,
                Token::Ge => BinOp::Ge,
                _ => break,
            };
            self.pos += 1;
            let right = self.parse_additive(depth)?;
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_additive(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_multiplicative(depth)?;
        loop {
            let op = match self.peek() {
                Token::Plus => BinOp::Add,
                Token::Minus => BinOp::Sub,
                _ => break,
            };
            self.pos += 1;
            let right = self.parse_multiplicative(depth)?;
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_multiplicative(&mut self, depth: usize) -> Result<Expr, String> {
        let mut left = self.parse_unary(depth)?;
        loop {
            let op = match self.peek() {
                Token::Star => BinOp::Mul,
                Token::Slash => BinOp::Div,
                Token::Percent => BinOp::Mod,
                _ => break,
            };
            self.pos += 1;
            let right = self.parse_unary(depth)?;
            left = Expr::Binary {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_unary(&mut self, depth: usize) -> Result<Expr, String> {
        if depth > MAX_DEPTH {
            return Err("expression nesting depth exceeded".to_owned());
        }
        match self.peek() {
            Token::Bang => {
                self.pos += 1;
                Ok(Expr::Unary {
                    op: UnaryOp::Not,
                    expr: Box::new(self.parse_unary(depth + 1)?),
                })
            }
            Token::Minus => {
                self.pos += 1;
                Ok(Expr::Unary {
                    op: UnaryOp::Neg,
                    expr: Box::new(self.parse_unary(depth + 1)?),
                })
            }
            Token::Ident(k) if k == "typeof" => {
                self.pos += 1;
                Ok(Expr::Unary {
                    op: UnaryOp::Typeof,
                    expr: Box::new(self.parse_unary(depth + 1)?),
                })
            }
            Token::Ident(k) if k == "await" => {
                self.pos += 1;
                self.parse_unary(depth + 1)
            }
            _ => self.parse_postfix(depth),
        }
    }

    fn parse_postfix(&mut self, depth: usize) -> Result<Expr, String> {
        let mut expr = self.parse_primary(depth)?;
        loop {
            match self.peek() {
                Token::Dot | Token::OptDot => {
                    let optional = matches!(self.advance(), Token::OptDot);
                    if optional && matches!(self.peek(), Token::LBracket) {
                        self.pos += 1;
                        let index = self.parse_expr(depth + 1)?;
                        self.expect(&Token::RBracket)?;
                        expr = Expr::Index {
                            object: Box::new(expr),
                            index: Box::new(index),
                            optional: true,
                        };
                        continue;
                    }
                    let Token::Ident(prop) = self.advance() else {
                        return Err("expected property name after '.'".to_owned());
                    };
                    expr = Expr::Member {
                        object: Box::new(expr),
                        prop,
                        optional,
                    };
                }
                Token::LBracket => {
                    self.pos += 1;
                    let index = self.parse_expr(depth + 1)?;
                    self.expect(&Token::RBracket)?;
                    expr = Expr::Index {
                        object: Box::new(expr),
                        index: Box::new(index),
                        optional: false,
                    };
                }
                Token::LParen => {
                    self.pos += 1;
                    let mut args = Vec::new();
                    if !matches!(self.peek(), Token::RParen) {
                        loop {
                            args.push(self.parse_expr(depth + 1)?);
                            if matches!(self.peek(), Token::Comma) {
                                self.pos += 1;
                                if matches!(self.peek(), Token::RParen) {
                                    break;
                                }
                            } else {
                                break;
                            }
                        }
                    }
                    self.expect(&Token::RParen)?;
                    expr = Expr::Call {
                        callee: Box::new(expr),
                        args,
                    };
                }
                _ => break,
            }
        }
        Ok(expr)
    }

    fn parse_primary(&mut self, depth: usize) -> Result<Expr, String> {
        if depth > MAX_DEPTH {
            return Err("expression nesting depth exceeded".to_owned());
        }
        match self.advance() {
            Token::Number(n) => Ok(Expr::Number(n)),
            Token::Str(s) => Ok(Expr::Str(s)),
            Token::Template(parts) => {
                let mut parsed = Vec::with_capacity(parts.len());
                for part in parts {
                    match part {
                        TemplatePart::Lit(s) => parsed.push(ParsedTemplatePart::Lit(s)),
                        TemplatePart::Expr(src) => {
                            let toks = tokenize(&src)?;
                            let mut sub = Parser {
                                tokens: toks,
                                pos: 0,
                            };
                            let expr = sub.parse_expr(depth + 1)?;
                            if !matches!(sub.peek(), Token::Eof) {
                                return Err(format!(
                                    "unexpected trailing token {:?} in template expression",
                                    sub.peek()
                                ));
                            }
                            parsed.push(ParsedTemplatePart::Expr(expr));
                        }
                    }
                }
                Ok(Expr::Template(parsed))
            }
            Token::Ident(name) => match name.as_str() {
                "null" => Ok(Expr::Null),
                "undefined" => Ok(Expr::Undefined),
                "true" => Ok(Expr::Bool(true)),
                "false" => Ok(Expr::Bool(false)),
                "new" => {
                    // Support `new Date().getTime()` / `new Date().toISOString()`
                    let ctor = self.parse_postfix(depth + 1)?;
                    Ok(ctor)
                }
                _ => Ok(Expr::Ident(name)),
            },
            Token::LParen => {
                let inner = self.parse_expr(depth + 1)?;
                self.expect(&Token::RParen)?;
                Ok(inner)
            }
            Token::LBracket => {
                let mut items = Vec::new();
                while !matches!(self.peek(), Token::RBracket | Token::Eof) {
                    if matches!(self.peek(), Token::Spread) {
                        self.pos += 1;
                        items.push(ArrayItem::Spread(self.parse_expr(depth + 1)?));
                    } else {
                        items.push(ArrayItem::Expr(self.parse_expr(depth + 1)?));
                    }
                    if matches!(self.peek(), Token::Comma) {
                        self.pos += 1;
                    } else {
                        break;
                    }
                }
                self.expect(&Token::RBracket)?;
                Ok(Expr::Array(items))
            }
            Token::LBrace => {
                let mut entries = Vec::new();
                while !matches!(self.peek(), Token::RBrace | Token::Eof) {
                    if matches!(self.peek(), Token::Spread) {
                        self.pos += 1;
                        entries.push(ObjectEntry::Spread(self.parse_expr(depth + 1)?));
                    } else {
                        let key = match self.advance() {
                            Token::Ident(k) | Token::Str(k) => k,
                            Token::Number(n) => format_js_number(n),
                            other => return Err(format!("invalid object key {other:?}")),
                        };
                        if matches!(self.peek(), Token::Colon) {
                            self.pos += 1;
                            let val = self.parse_expr(depth + 1)?;
                            entries.push(ObjectEntry::Prop(key, val));
                        } else {
                            // Shorthand `{ key }`
                            entries.push(ObjectEntry::Prop(key.clone(), Expr::Ident(key)));
                        }
                    }
                    if matches!(self.peek(), Token::Comma) {
                        self.pos += 1;
                    } else {
                        break;
                    }
                }
                self.expect(&Token::RBrace)?;
                Ok(Expr::Object(entries))
            }
            other => Err(format!("unexpected token {other:?} in script")),
        }
    }
}

// =============================================================================
// Runtime Values & Evaluator
// =============================================================================

#[derive(Clone, Debug)]
enum JsVal {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    Str(String),
    Array(Vec<JsVal>),
    Object(BTreeMap<String, JsVal>),
    WordArray(Vec<u8>),
    Closure {
        params: Vec<String>,
        body: ArrowBody,
    },
    Builtin(&'static str),
}

impl JsVal {
    fn from_json(v: Value) -> Self {
        match v {
            Value::Null => Self::Null,
            Value::Bool(b) => Self::Bool(b),
            Value::Number(n) => Self::Number(n.as_f64().unwrap_or(0.0)),
            Value::String(s) => Self::Str(s),
            Value::Array(arr) => Self::Array(arr.into_iter().map(Self::from_json).collect()),
            Value::Object(map) => Self::Object(
                map.into_iter()
                    .map(|(k, v)| (k, Self::from_json(v)))
                    .collect(),
            ),
        }
    }

    fn into_json(self) -> Value {
        match self {
            Self::Undefined | Self::Null | Self::Closure { .. } | Self::Builtin(_) => Value::Null,
            Self::Bool(b) => Value::Bool(b),
            Self::Number(n) => {
                if n.is_finite() {
                    if n.fract() == 0.0 && n >= (i64::MIN as f64) && n <= (i64::MAX as f64) {
                        Value::Number(Number::from(n as i64))
                    } else {
                        Number::from_f64(n).map_or(Value::Null, Value::Number)
                    }
                } else {
                    Value::Null
                }
            }
            Self::Str(s) => Value::String(s),
            Self::Array(arr) => Value::Array(arr.into_iter().map(Self::into_json).collect()),
            Self::Object(map) => {
                let mut out = JsonMap::with_capacity(map.len());
                for (k, v) in map {
                    if !matches!(v, Self::Undefined) {
                        out.insert(k, v.into_json());
                    }
                }
                Value::Object(out)
            }
            Self::WordArray(bytes) => Value::String(hex::encode(bytes)),
        }
    }

    fn to_js_string(&self) -> String {
        match self {
            Self::Undefined => "undefined".to_owned(),
            Self::Null => "null".to_owned(),
            Self::Bool(b) => b.to_string(),
            Self::Number(n) => format_js_number(*n),
            Self::Str(s) => s.clone(),
            Self::WordArray(bytes) => hex::encode(bytes),
            Self::Array(arr) => arr
                .iter()
                .map(Self::to_js_string)
                .collect::<Vec<_>>()
                .join(","),
            Self::Object(_) => "[object Object]".to_owned(),
            Self::Closure { .. } | Self::Builtin(_) => "[function]".to_owned(),
        }
    }

    fn is_truthy(&self) -> bool {
        match self {
            Self::Undefined | Self::Null => false,
            Self::Bool(b) => *b,
            Self::Number(n) => *n != 0.0 && !n.is_nan(),
            Self::Str(s) => !s.is_empty(),
            Self::Array(_)
            | Self::Object(_)
            | Self::WordArray(_)
            | Self::Closure { .. }
            | Self::Builtin(_) => true,
        }
    }

    fn to_number(&self) -> f64 {
        match self {
            Self::Undefined => f64::NAN,
            Self::Null => 0.0,
            Self::Bool(true) => 1.0,
            Self::Bool(false) => 0.0,
            Self::Number(n) => *n,
            Self::Str(s) => {
                let t = s.trim();
                if t.is_empty() {
                    0.0
                } else {
                    t.parse::<f64>().unwrap_or(f64::NAN)
                }
            }
            _ => f64::NAN,
        }
    }

    fn strict_eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Undefined, Self::Undefined) | (Self::Null, Self::Null) => true,
            (Self::Bool(a), Self::Bool(b)) => a == b,
            (Self::Number(a), Self::Number(b)) => a == b,
            (Self::Str(a), Self::Str(b)) => a == b,
            _ => false,
        }
    }

    fn loose_eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Null, Self::Undefined) | (Self::Undefined, Self::Null) => true,
            (Self::Number(a), Self::Str(_)) => *a == other.to_number(),
            (Self::Str(_), Self::Number(b)) => self.to_number() == *b,
            _ => self.strict_eq(other),
        }
    }
}

fn format_js_number(n: f64) -> String {
    if n.is_nan() {
        return "NaN".to_owned();
    }
    if n.is_infinite() {
        return if n.is_sign_positive() {
            "Infinity".to_owned()
        } else {
            "-Infinity".to_owned()
        };
    }
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        n.to_string()
    }
}

enum ControlFlow {
    None,
    Return(JsVal),
}

struct Vm {
    scopes: Vec<HashMap<String, JsVal>>,
    steps: usize,
    alloc_units: usize,
    req_url: String,
    req_method: String,
    req_headers: HashMap<String, String>,
    req_query: HashMap<String, String>,
    req_body: Option<Value>,
    resp_status: u16,
    resp_headers: HashMap<String, String>,
    resp_text: String,
    resp_json: Option<Value>,
    variables: HashMap<String, String>,
}

impl Vm {
    fn new_pre(ctx: PreScriptContext) -> Self {
        Self {
            scopes: vec![HashMap::new()],
            steps: 0,
            alloc_units: 0,
            req_url: ctx.url,
            req_method: ctx.method,
            req_headers: ctx.headers,
            req_query: ctx.query,
            req_body: ctx.body,
            resp_status: 0,
            resp_headers: HashMap::new(),
            resp_text: String::new(),
            resp_json: None,
            variables: ctx.variables,
        }
    }

    fn new_post(input: PostScriptInput) -> Self {
        Self {
            scopes: vec![HashMap::new()],
            steps: 0,
            alloc_units: 0,
            req_url: String::new(),
            req_method: String::new(),
            req_headers: HashMap::new(),
            req_query: HashMap::new(),
            req_body: None,
            resp_status: input.status,
            resp_headers: input.headers,
            resp_text: input.body_text,
            resp_json: input.body_json,
            variables: input.variables,
        }
    }

    fn tick(&mut self) -> Result<(), String> {
        self.steps += 1;
        if self.steps > MAX_STEPS {
            return Err("script execution step budget exceeded".to_owned());
        }
        Ok(())
    }

    fn charge_alloc(&mut self, units: usize) -> Result<(), String> {
        self.alloc_units = self.alloc_units.saturating_add(units);
        if self.alloc_units > MAX_TOTAL_ALLOC_UNITS {
            return Err("script memory allocation budget exceeded".to_owned());
        }
        Ok(())
    }

    fn check_string_len(&mut self, len: usize) -> Result<(), String> {
        if len > MAX_STRING_BYTES {
            return Err("script string size limit exceeded".to_owned());
        }
        self.charge_alloc(len)
    }

    fn check_array_len(&mut self, len: usize) -> Result<(), String> {
        if len > MAX_ARRAY_LEN {
            return Err("script array length limit exceeded".to_owned());
        }
        self.charge_alloc(len.saturating_mul(8))
    }

    fn check_object_len(&mut self, len: usize) -> Result<(), String> {
        if len > MAX_OBJECT_KEYS {
            return Err("script object key limit exceeded".to_owned());
        }
        self.charge_alloc(len.saturating_mul(16))
    }

    fn upsert_req_header(&mut self, key: &str, value: String) {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return;
        }
        self.req_headers
            .retain(|existing, _| !existing.eq_ignore_ascii_case(trimmed));
        self.req_headers.insert(trimmed.to_owned(), value);
    }

    fn get_req_header(&self, key: &str) -> Option<&str> {
        self.req_headers
            .iter()
            .find(|(hk, _)| hk.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }

    fn get_var(&self, name: &str) -> JsVal {
        for scope in self.scopes.iter().rev() {
            if let Some(v) = scope.get(name) {
                return v.clone();
            }
        }
        match name {
            "pm" => JsVal::Builtin("pm"),
            "CryptoJS" => JsVal::Builtin("CryptoJS"),
            "JSON" => JsVal::Builtin("JSON"),
            "Object" => JsVal::Builtin("Object"),
            "Array" => JsVal::Builtin("Array"),
            "Math" => JsVal::Builtin("Math"),
            "Date" => JsVal::Builtin("Date"),
            "String" => JsVal::Builtin("String"),
            "Number" => JsVal::Builtin("Number"),
            "Boolean" => JsVal::Builtin("Boolean"),
            "parseInt" => JsVal::Builtin("parseInt"),
            "parseFloat" => JsVal::Builtin("parseFloat"),
            "encodeURIComponent" => JsVal::Builtin("encodeURIComponent"),
            "decodeURIComponent" => JsVal::Builtin("decodeURIComponent"),
            "btoa" => JsVal::Builtin("btoa"),
            "atob" => JsVal::Builtin("atob"),
            "console" => JsVal::Builtin("console"),
            _ => JsVal::Undefined,
        }
    }

    fn declare_var(&mut self, name: String, val: JsVal) {
        if let Some(scope) = self.scopes.last_mut() {
            scope.insert(name, val);
        }
    }

    fn set_var(&mut self, name: &str, val: JsVal) {
        for scope in self.scopes.iter_mut().rev() {
            if scope.contains_key(name) {
                scope.insert(name.to_owned(), val);
                return;
            }
        }
        self.declare_var(name.to_owned(), val);
    }

    fn exec_block(&mut self, stmts: &[Stmt], depth: usize) -> Result<ControlFlow, String> {
        if depth > MAX_DEPTH {
            return Err("script execution depth exceeded".to_owned());
        }
        for stmt in stmts {
            self.tick()?;
            match stmt {
                Stmt::VarDecl { name, init } => {
                    let val = match init {
                        Some(expr) => self.eval_expr(expr, depth + 1)?,
                        None => JsVal::Undefined,
                    };
                    self.declare_var(name.clone(), val);
                }
                Stmt::Expr(expr) => {
                    let _ = self.eval_expr(expr, depth + 1)?;
                }
                Stmt::Return(expr_opt) => {
                    let val = match expr_opt {
                        Some(expr) => self.eval_expr(expr, depth + 1)?,
                        None => JsVal::Undefined,
                    };
                    return Ok(ControlFlow::Return(val));
                }
                Stmt::If {
                    cond,
                    then_branch,
                    else_branch,
                } => {
                    if self.eval_expr(cond, depth + 1)?.is_truthy() {
                        if let ControlFlow::Return(v) = self.exec_block(then_branch, depth + 1)? {
                            return Ok(ControlFlow::Return(v));
                        }
                    } else if let Some(eb) = else_branch
                        && let ControlFlow::Return(v) = self.exec_block(eb, depth + 1)?
                    {
                        return Ok(ControlFlow::Return(v));
                    }
                }
                Stmt::ForOf {
                    var_name,
                    iterable,
                    body,
                } => {
                    let iter_val = self.eval_expr(iterable, depth + 1)?;
                    let items = match iter_val {
                        JsVal::Array(arr) => arr,
                        _ => Vec::new(),
                    };
                    for item in items {
                        self.tick()?;
                        self.scopes.push(HashMap::new());
                        self.declare_var(var_name.clone(), item);
                        let res = self.exec_block(body, depth + 1);
                        self.scopes.pop();
                        if let ControlFlow::Return(v) = res? {
                            return Ok(ControlFlow::Return(v));
                        }
                    }
                }
                Stmt::Block(inner) => {
                    self.scopes.push(HashMap::new());
                    let res = self.exec_block(inner, depth + 1);
                    self.scopes.pop();
                    if let ControlFlow::Return(v) = res? {
                        return Ok(ControlFlow::Return(v));
                    }
                }
            }
        }
        Ok(ControlFlow::None)
    }

    fn eval_expr(&mut self, expr: &Expr, depth: usize) -> Result<JsVal, String> {
        self.tick()?;
        if depth > MAX_DEPTH {
            return Err("script evaluation depth exceeded".to_owned());
        }
        match expr {
            Expr::Null => Ok(JsVal::Null),
            Expr::Undefined => Ok(JsVal::Undefined),
            Expr::Bool(b) => Ok(JsVal::Bool(*b)),
            Expr::Number(n) => Ok(JsVal::Number(*n)),
            Expr::Str(s) => Ok(JsVal::Str(s.clone())),
            Expr::Template(parts) => {
                let mut out = String::new();
                for part in parts {
                    match part {
                        ParsedTemplatePart::Lit(s) => out.push_str(s),
                        ParsedTemplatePart::Expr(e) => {
                            out.push_str(&self.eval_expr(e, depth + 1)?.to_js_string());
                        }
                    }
                    self.check_string_len(out.len())?;
                }
                Ok(JsVal::Str(out))
            }
            Expr::Ident(name) => Ok(self.get_var(name)),
            Expr::Array(items) => {
                let mut out = Vec::with_capacity(items.len().min(MAX_ARRAY_LEN));
                for item in items {
                    match item {
                        ArrayItem::Expr(e) => {
                            out.push(self.eval_expr(e, depth + 1)?);
                            self.check_array_len(out.len())?;
                        }
                        ArrayItem::Spread(e) => {
                            if let JsVal::Array(arr) = self.eval_expr(e, depth + 1)? {
                                let next_len = out.len().saturating_add(arr.len());
                                self.check_array_len(next_len)?;
                                out.extend(arr);
                            }
                        }
                    }
                }
                Ok(JsVal::Array(out))
            }
            Expr::Object(entries) => {
                let mut map = BTreeMap::new();
                for entry in entries {
                    match entry {
                        ObjectEntry::Prop(k, v) => {
                            let val = self.eval_expr(v, depth + 1)?;
                            map.insert(k.clone(), val);
                            self.check_object_len(map.len())?;
                        }
                        ObjectEntry::Spread(e) => {
                            if let JsVal::Object(other) = self.eval_expr(e, depth + 1)? {
                                let next_len = map.len().saturating_add(other.len());
                                self.check_object_len(next_len)?;
                                for (k, v) in other {
                                    map.insert(k, v);
                                }
                            }
                        }
                    }
                }
                Ok(JsVal::Object(map))
            }
            Expr::Member {
                object,
                prop,
                optional,
            } => {
                let obj = self.eval_expr(object, depth + 1)?;
                if *optional && matches!(obj, JsVal::Null | JsVal::Undefined) {
                    return Ok(JsVal::Undefined);
                }
                Ok(self.get_member(&obj, prop))
            }
            Expr::Index {
                object,
                index,
                optional,
            } => {
                let obj = self.eval_expr(object, depth + 1)?;
                if *optional && matches!(obj, JsVal::Null | JsVal::Undefined) {
                    return Ok(JsVal::Undefined);
                }
                let idx = self.eval_expr(index, depth + 1)?;
                Ok(self.get_index(&obj, &idx))
            }
            Expr::Assign {
                target,
                value,
                plus_assign,
            } => {
                let rhs = self.eval_expr(value, depth + 1)?;
                self.assign_target(target, rhs, *plus_assign, depth + 1)
            }
            Expr::Unary { op, expr } => {
                let v = self.eval_expr(expr, depth + 1)?;
                match op {
                    UnaryOp::Not => Ok(JsVal::Bool(!v.is_truthy())),
                    UnaryOp::Neg => Ok(JsVal::Number(-v.to_number())),
                    UnaryOp::Typeof => {
                        let t = match v {
                            JsVal::Undefined => "undefined",
                            JsVal::Bool(_) => "boolean",
                            JsVal::Number(_) => "number",
                            JsVal::Str(_) => "string",
                            JsVal::Closure { .. } | JsVal::Builtin(_) => "function",
                            JsVal::Null
                            | JsVal::Array(_)
                            | JsVal::Object(_)
                            | JsVal::WordArray(_) => "object",
                        };
                        Ok(JsVal::Str(t.to_owned()))
                    }
                }
            }
            Expr::Binary { op, left, right } => {
                match op {
                    BinOp::And => {
                        let l = self.eval_expr(left, depth + 1)?;
                        return if !l.is_truthy() {
                            Ok(l)
                        } else {
                            self.eval_expr(right, depth + 1)
                        };
                    }
                    BinOp::Or => {
                        let l = self.eval_expr(left, depth + 1)?;
                        return if l.is_truthy() {
                            Ok(l)
                        } else {
                            self.eval_expr(right, depth + 1)
                        };
                    }
                    BinOp::Nullish => {
                        let l = self.eval_expr(left, depth + 1)?;
                        return if !matches!(l, JsVal::Null | JsVal::Undefined) {
                            Ok(l)
                        } else {
                            self.eval_expr(right, depth + 1)
                        };
                    }
                    _ => {}
                }
                let l = self.eval_expr(left, depth + 1)?;
                let r = self.eval_expr(right, depth + 1)?;
                if matches!(op, BinOp::Add)
                    && (matches!(l, JsVal::Str(_)) || matches!(r, JsVal::Str(_)))
                {
                    let ls = l.to_js_string();
                    let rs = r.to_js_string();
                    let total_len = ls.len().saturating_add(rs.len());
                    self.check_string_len(total_len)?;
                    let mut combined = String::with_capacity(total_len);
                    combined.push_str(&ls);
                    combined.push_str(&rs);
                    return Ok(JsVal::Str(combined));
                }
                Ok(match op {
                    BinOp::Add => JsVal::Number(l.to_number() + r.to_number()),
                    BinOp::Sub => JsVal::Number(l.to_number() - r.to_number()),
                    BinOp::Mul => JsVal::Number(l.to_number() * r.to_number()),
                    BinOp::Div => JsVal::Number(l.to_number() / r.to_number()),
                    BinOp::Mod => JsVal::Number(l.to_number() % r.to_number()),
                    BinOp::Eq => JsVal::Bool(l.loose_eq(&r)),
                    BinOp::StrictEq => JsVal::Bool(l.strict_eq(&r)),
                    BinOp::Neq => JsVal::Bool(!l.loose_eq(&r)),
                    BinOp::StrictNeq => JsVal::Bool(!l.strict_eq(&r)),
                    BinOp::Lt => JsVal::Bool(l.to_number() < r.to_number()),
                    BinOp::Le => JsVal::Bool(l.to_number() <= r.to_number()),
                    BinOp::Gt => JsVal::Bool(l.to_number() > r.to_number()),
                    BinOp::Ge => JsVal::Bool(l.to_number() >= r.to_number()),
                    BinOp::And | BinOp::Or | BinOp::Nullish => unreachable!(),
                })
            }
            Expr::Ternary {
                cond,
                then_expr,
                else_expr,
            } => {
                if self.eval_expr(cond, depth + 1)?.is_truthy() {
                    self.eval_expr(then_expr, depth + 1)
                } else {
                    self.eval_expr(else_expr, depth + 1)
                }
            }
            Expr::Arrow { params, body } => Ok(JsVal::Closure {
                params: params.clone(),
                body: body.clone(),
            }),
            Expr::Call { callee, args } => {
                let mut eval_args = Vec::with_capacity(args.len());
                for a in args {
                    eval_args.push(self.eval_expr(a, depth + 1)?);
                }
                // Method calls preserve receiver (and support in-place `arr.push(...)` on local array vars)
                if let Expr::Member {
                    object,
                    prop,
                    optional,
                } = callee.as_ref()
                {
                    if prop == "push"
                        && let Expr::Ident(var_name) = object.as_ref()
                    {
                        let mut cur = self.get_var(var_name);
                        if let JsVal::Array(ref mut arr) = cur {
                            let next_len = arr.len().saturating_add(eval_args.len());
                            self.check_array_len(next_len)?;
                            arr.extend(eval_args);
                            let len_val = arr.len() as f64;
                            self.set_var(var_name, cur);
                            return Ok(JsVal::Number(len_val));
                        }
                    }
                    let receiver = self.eval_expr(object, depth + 1)?;
                    if *optional && matches!(receiver, JsVal::Null | JsVal::Undefined) {
                        return Ok(JsVal::Undefined);
                    }
                    return self.call_method(receiver, prop, eval_args, depth + 1);
                }
                let func = self.eval_expr(callee, depth + 1)?;
                self.call_value(func, eval_args, depth + 1)
            }
        }
    }

    fn get_member(&self, obj: &JsVal, prop: &str) -> JsVal {
        match obj {
            JsVal::Object(map) => map.get(prop).cloned().unwrap_or(JsVal::Undefined),
            JsVal::Array(arr) if prop == "length" => JsVal::Number(arr.len() as f64),
            JsVal::Str(s) if prop == "length" => JsVal::Number(s.encode_utf16().count() as f64),
            JsVal::Builtin("pm") => match prop {
                "variables" | "globals" | "collectionVariables" | "environment" => {
                    JsVal::Builtin("pm.variables")
                }
                "request" => JsVal::Builtin("pm.request"),
                "response" => JsVal::Builtin("pm.response"),
                _ => JsVal::Undefined,
            },
            JsVal::Builtin("pm.request") => match prop {
                "url" => JsVal::Str(self.req_url.clone()),
                "method" => JsVal::Str(self.req_method.clone()),
                "headers" => JsVal::Builtin("pm.request.headers"),
                "query" => JsVal::Builtin("pm.request.query"),
                "body" => self
                    .req_body
                    .clone()
                    .map(JsVal::from_json)
                    .unwrap_or(JsVal::Undefined),
                _ => JsVal::Undefined,
            },
            JsVal::Builtin("pm.request.headers") => self
                .get_req_header(prop)
                .map(|v| JsVal::Str(v.to_owned()))
                .unwrap_or(JsVal::Undefined),
            JsVal::Builtin("pm.request.query") => self
                .req_query
                .get(prop)
                .map(|v| JsVal::Str(v.clone()))
                .unwrap_or(JsVal::Undefined),
            JsVal::Builtin("pm.response") => match prop {
                "code" | "status" => JsVal::Number(f64::from(self.resp_status)),
                "headers" => {
                    let mut m = BTreeMap::new();
                    for (k, v) in &self.resp_headers {
                        m.insert(k.clone(), JsVal::Str(v.clone()));
                    }
                    JsVal::Object(m)
                }
                _ => JsVal::Undefined,
            },
            JsVal::Builtin("CryptoJS") => match prop {
                "enc" => JsVal::Builtin("CryptoJS.enc"),
                _ => JsVal::Undefined,
            },
            JsVal::Builtin("CryptoJS.enc") => match prop {
                "Hex" => JsVal::Builtin("enc.Hex"),
                "Base64" => JsVal::Builtin("enc.Base64"),
                "Utf8" => JsVal::Builtin("enc.Utf8"),
                _ => JsVal::Undefined,
            },
            _ => JsVal::Undefined,
        }
    }

    fn get_index(&self, obj: &JsVal, idx: &JsVal) -> JsVal {
        match obj {
            JsVal::Array(arr) => {
                let n = idx.to_number();
                if n.is_finite() && n >= 0.0 {
                    arr.get(n as usize).cloned().unwrap_or(JsVal::Undefined)
                } else {
                    JsVal::Undefined
                }
            }
            JsVal::Object(map) => map
                .get(&idx.to_js_string())
                .cloned()
                .unwrap_or(JsVal::Undefined),
            JsVal::Builtin("pm.request.headers") => self
                .get_req_header(&idx.to_js_string())
                .map(|v| JsVal::Str(v.to_owned()))
                .unwrap_or(JsVal::Undefined),
            JsVal::Builtin("pm.request.query") => self
                .req_query
                .get(&idx.to_js_string())
                .map(|v| JsVal::Str(v.clone()))
                .unwrap_or(JsVal::Undefined),
            _ => JsVal::Undefined,
        }
    }

    fn assign_target(
        &mut self,
        target: &Expr,
        rhs: JsVal,
        plus_assign: bool,
        depth: usize,
    ) -> Result<JsVal, String> {
        let combine = |vm: &mut Self, prev: JsVal, next: JsVal| -> Result<JsVal, String> {
            if !plus_assign {
                return Ok(next);
            }
            if matches!(prev, JsVal::Str(_)) || matches!(next, JsVal::Str(_)) {
                let ps = prev.to_js_string();
                let ns = next.to_js_string();
                let total_len = ps.len().saturating_add(ns.len());
                vm.check_string_len(total_len)?;
                let mut combined = String::with_capacity(total_len);
                combined.push_str(&ps);
                combined.push_str(&ns);
                Ok(JsVal::Str(combined))
            } else {
                Ok(JsVal::Number(prev.to_number() + next.to_number()))
            }
        };
        match target {
            Expr::Ident(name) => {
                let prev = self.get_var(name);
                let next = combine(self, prev, rhs)?;
                self.set_var(name, next.clone());
                Ok(next)
            }
            Expr::Member { object, prop, .. } => {
                let recv = self.eval_expr(object, depth + 1)?;
                match recv {
                    JsVal::Builtin("pm.request") => {
                        match prop.as_str() {
                            "url" => self.req_url = rhs.to_js_string(),
                            "method" => self.req_method = rhs.to_js_string(),
                            "body" => self.req_body = Some(rhs.clone().into_json()),
                            _ => {}
                        }
                        Ok(rhs)
                    }
                    JsVal::Builtin("pm.request.headers") => {
                        self.upsert_req_header(prop, rhs.to_js_string());
                        Ok(rhs)
                    }
                    JsVal::Builtin("pm.request.query") => {
                        self.req_query.insert(prop.clone(), rhs.to_js_string());
                        Ok(rhs)
                    }
                    _ => {
                        // Local object variable mutation: `obj.prop = val`
                        if let Expr::Ident(var_name) = object.as_ref() {
                            let mut cur = self.get_var(var_name);
                            if let JsVal::Object(ref mut map) = cur {
                                let prev = map.get(prop).cloned().unwrap_or(JsVal::Undefined);
                                let next = combine(self, prev, rhs)?;
                                map.insert(prop.clone(), next.clone());
                                self.check_object_len(map.len())?;
                                self.set_var(var_name, cur);
                                return Ok(next);
                            }
                        }
                        Ok(rhs)
                    }
                }
            }
            Expr::Index { object, index, .. } => {
                let recv = self.eval_expr(object, depth + 1)?;
                let key = self.eval_expr(index, depth + 1)?.to_js_string();
                match recv {
                    JsVal::Builtin("pm.request.headers") => {
                        self.upsert_req_header(&key, rhs.to_js_string());
                        Ok(rhs)
                    }
                    JsVal::Builtin("pm.request.query") => {
                        self.req_query.insert(key, rhs.to_js_string());
                        Ok(rhs)
                    }
                    _ => {
                        if let Expr::Ident(var_name) = object.as_ref() {
                            let mut cur = self.get_var(var_name);
                            if let JsVal::Object(ref mut map) = cur {
                                let prev = map.get(&key).cloned().unwrap_or(JsVal::Undefined);
                                let next = combine(self, prev, rhs)?;
                                map.insert(key, next.clone());
                                self.check_object_len(map.len())?;
                                self.set_var(var_name, cur);
                                return Ok(next);
                            }
                        }
                        Ok(rhs)
                    }
                }
            }
            _ => Err("unsupported assignment target in script".to_owned()),
        }
    }

    fn call_value(&mut self, func: JsVal, args: Vec<JsVal>, depth: usize) -> Result<JsVal, String> {
        self.tick()?;
        if depth > MAX_DEPTH {
            return Err("call recursion depth exceeded".to_owned());
        }
        match func {
            JsVal::Closure { params, body } => {
                self.scopes.push(HashMap::new());
                for (i, p) in params.iter().enumerate() {
                    let arg = args.get(i).cloned().unwrap_or(JsVal::Undefined);
                    self.declare_var(p.clone(), arg);
                }
                let res = match body {
                    ArrowBody::Expr(e) => self.eval_expr(&e, depth + 1),
                    ArrowBody::Block(stmts) => match self.exec_block(&stmts, depth + 1)? {
                        ControlFlow::Return(v) => Ok(v),
                        ControlFlow::None => Ok(JsVal::Undefined),
                    },
                };
                self.scopes.pop();
                res
            }
            JsVal::Builtin("String") => Ok(JsVal::Str(
                args.first().map(JsVal::to_js_string).unwrap_or_default(),
            )),
            JsVal::Builtin("Number") => Ok(JsVal::Number(
                args.first().map(JsVal::to_number).unwrap_or(0.0),
            )),
            JsVal::Builtin("Boolean") => {
                Ok(JsVal::Bool(args.first().is_some_and(JsVal::is_truthy)))
            }
            JsVal::Builtin("parseInt") => {
                let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                let radix = args
                    .get(1)
                    .map(|v| v.to_number() as u32)
                    .filter(|r| (2..=36).contains(r))
                    .unwrap_or(10);
                let n = i64::from_str_radix(s.trim(), radix)
                    .map(|i| i as f64)
                    .unwrap_or(f64::NAN);
                Ok(JsVal::Number(n))
            }
            JsVal::Builtin("parseFloat") => {
                let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                Ok(JsVal::Number(s.trim().parse::<f64>().unwrap_or(f64::NAN)))
            }
            JsVal::Builtin("encodeURIComponent") => {
                let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                let enc: String = url::form_urlencoded::byte_serialize(s.as_bytes()).collect();
                Ok(JsVal::Str(enc.replace('+', "%20")))
            }
            JsVal::Builtin("decodeURIComponent") => {
                let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                let decoded = url::form_urlencoded::parse(format!("v={s}").as_bytes())
                    .next()
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or(s);
                Ok(JsVal::Str(decoded))
            }
            JsVal::Builtin("btoa") => {
                let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                Ok(JsVal::Str(BASE64_STANDARD.encode(s.as_bytes())))
            }
            JsVal::Builtin("atob") => {
                let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                let bytes = BASE64_STANDARD
                    .decode(s.trim().as_bytes())
                    .map_err(|_| "atob failed: invalid base64".to_owned())?;
                Ok(JsVal::Str(String::from_utf8_lossy(&bytes).into_owned()))
            }
            JsVal::Builtin("Date") => Ok(JsVal::Builtin("DateInstance")),
            _ => Ok(JsVal::Undefined),
        }
    }

    fn call_method(
        &mut self,
        receiver: JsVal,
        method: &str,
        args: Vec<JsVal>,
        depth: usize,
    ) -> Result<JsVal, String> {
        match receiver {
            JsVal::Builtin("pm") => match method {
                "test" | "expect" => Ok(JsVal::Builtin("pm.expect")),
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("pm.expect") => Ok(JsVal::Builtin("pm.expect")),
            JsVal::Builtin("console") => Ok(JsVal::Undefined),
            JsVal::Builtin("pm.variables") => match method {
                "get" => {
                    let k = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    Ok(self
                        .variables
                        .get(&k)
                        .map(|v| JsVal::Str(v.clone()))
                        .unwrap_or(JsVal::Undefined))
                }
                "set" => {
                    let k = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    let v = args.get(1).map(JsVal::to_js_string).unwrap_or_default();
                    if !k.is_empty() {
                        self.variables.insert(k, v);
                    }
                    Ok(JsVal::Undefined)
                }
                "has" => {
                    let k = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    Ok(JsVal::Bool(self.variables.contains_key(&k)))
                }
                "unset" | "remove" => {
                    let k = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    self.variables.remove(&k);
                    Ok(JsVal::Undefined)
                }
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("pm.request.headers") => match method {
                "add" | "upsert" => {
                    if let Some(first) = args.first() {
                        match first {
                            JsVal::Object(map) => {
                                let k = map
                                    .get("key")
                                    .or_else(|| map.get("name"))
                                    .map(JsVal::to_js_string)
                                    .unwrap_or_default();
                                let v = map
                                    .get("value")
                                    .map(JsVal::to_js_string)
                                    .unwrap_or_default();
                                self.upsert_req_header(&k, v);
                            }
                            JsVal::Str(k) => {
                                let v = args.get(1).map(JsVal::to_js_string).unwrap_or_default();
                                self.upsert_req_header(k, v);
                            }
                            _ => {}
                        }
                    }
                    Ok(JsVal::Undefined)
                }
                "get" => {
                    let k = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    Ok(self
                        .get_req_header(&k)
                        .map(|v| JsVal::Str(v.to_owned()))
                        .unwrap_or(JsVal::Undefined))
                }
                "has" => {
                    let k = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    Ok(JsVal::Bool(
                        self.req_headers
                            .keys()
                            .any(|hk| hk.eq_ignore_ascii_case(&k)),
                    ))
                }
                "remove" => {
                    let k = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    self.req_headers
                        .retain(|hk, _| !hk.eq_ignore_ascii_case(&k));
                    Ok(JsVal::Undefined)
                }
                "toObject" => {
                    let mut m = BTreeMap::new();
                    for (k, v) in &self.req_headers {
                        m.insert(k.clone(), JsVal::Str(v.clone()));
                    }
                    Ok(JsVal::Object(m))
                }
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("pm.response") => match method {
                "json" => {
                    let parsed = self
                        .resp_json
                        .clone()
                        .or_else(|| serde_json::from_str::<Value>(&self.resp_text).ok());
                    Ok(parsed.map(JsVal::from_json).unwrap_or(JsVal::Null))
                }
                "text" => Ok(JsVal::Str(self.resp_text.clone())),
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("CryptoJS") => {
                let to_crypto_bytes = |arg: Option<&JsVal>| -> Vec<u8> {
                    match arg {
                        Some(JsVal::WordArray(b)) => b.clone(),
                        Some(other) => other.to_js_string().into_bytes(),
                        None => Vec::new(),
                    }
                };
                let msg = to_crypto_bytes(args.first());
                let key = to_crypto_bytes(args.get(1));
                let digest_bytes: Vec<u8> = match method {
                    "MD5" => md5::Md5::digest(&msg).to_vec(),
                    "SHA1" => {
                        let ctx =
                            ring::digest::digest(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY, &msg);
                        ctx.as_ref().to_vec()
                    }
                    "SHA256" => Sha256::digest(&msg).to_vec(),
                    "SHA512" => Sha512::digest(&msg).to_vec(),
                    "HmacMD5" => hmac_md5(&key, &msg),
                    "HmacSHA1" => {
                        let k = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &key);
                        hmac::sign(&k, &msg).as_ref().to_vec()
                    }
                    "HmacSHA256" => {
                        let k = hmac::Key::new(hmac::HMAC_SHA256, &key);
                        hmac::sign(&k, &msg).as_ref().to_vec()
                    }
                    "HmacSHA512" => {
                        let k = hmac::Key::new(hmac::HMAC_SHA512, &key);
                        hmac::sign(&k, &msg).as_ref().to_vec()
                    }
                    _ => return Err(format!("unsupported CryptoJS method '{method}'")),
                };
                Ok(JsVal::WordArray(digest_bytes))
            }
            JsVal::Builtin("CryptoJS.enc") | JsVal::Builtin("enc.Utf8") => match method {
                "parse" => {
                    let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    Ok(JsVal::WordArray(s.into_bytes()))
                }
                "stringify" => {
                    let text = match args.first() {
                        Some(JsVal::WordArray(b)) => String::from_utf8_lossy(b).into_owned(),
                        Some(other) => other.to_js_string(),
                        None => String::new(),
                    };
                    Ok(JsVal::Str(text))
                }
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("enc.Base64") => match method {
                "stringify" => {
                    let bytes = match args.first() {
                        Some(JsVal::WordArray(b)) => b.clone(),
                        Some(other) => other.to_js_string().into_bytes(),
                        None => Vec::new(),
                    };
                    Ok(JsVal::Str(BASE64_STANDARD.encode(bytes)))
                }
                "parse" => {
                    let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    let decoded = BASE64_STANDARD
                        .decode(s.trim().as_bytes())
                        .unwrap_or_default();
                    Ok(JsVal::WordArray(decoded))
                }
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("enc.Hex") => match method {
                "stringify" => {
                    let bytes = match args.first() {
                        Some(JsVal::WordArray(b)) => b.clone(),
                        Some(other) => other.to_js_string().into_bytes(),
                        None => Vec::new(),
                    };
                    Ok(JsVal::Str(hex::encode(bytes)))
                }
                "parse" => {
                    let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    let clean = s
                        .trim()
                        .strip_prefix("0x")
                        .or_else(|| s.trim().strip_prefix("0X"))
                        .unwrap_or_else(|| s.trim());
                    let decoded = hex::decode(clean).unwrap_or_default();
                    Ok(JsVal::WordArray(decoded))
                }
                _ => Ok(JsVal::Undefined),
            },
            JsVal::WordArray(bytes) => match method {
                "toString" => match args.first() {
                    Some(JsVal::Builtin("enc.Base64")) => {
                        Ok(JsVal::Str(BASE64_STANDARD.encode(&bytes)))
                    }
                    Some(JsVal::Builtin("enc.Utf8")) => {
                        Ok(JsVal::Str(String::from_utf8_lossy(&bytes).into_owned()))
                    }
                    _ => Ok(JsVal::Str(hex::encode(&bytes))),
                },
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("JSON") => match method {
                "parse" => {
                    let s = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    let val: Value = serde_json::from_str(&s)
                        .map_err(|err| format!("JSON.parse failed: {err}"))?;
                    Ok(JsVal::from_json(val))
                }
                "stringify" => {
                    let v = args.first().cloned().unwrap_or(JsVal::Null).into_json();
                    Ok(JsVal::Str(serde_json::to_string(&v).unwrap_or_default()))
                }
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("Date") | JsVal::Builtin("DateInstance") => match method {
                "now" | "getTime" => Ok(JsVal::Number(crate::publications::now_millis() as f64)),
                "toISOString" => Ok(JsVal::Str(chrono::Utc::now().to_rfc3339())),
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("Math") => {
                let n = args.first().map(JsVal::to_number).unwrap_or(f64::NAN);
                Ok(JsVal::Number(match method {
                    "floor" => n.floor(),
                    "ceil" => n.ceil(),
                    "round" => n.round(),
                    "trunc" => n.trunc(),
                    "abs" => n.abs(),
                    "min" => args
                        .iter()
                        .map(JsVal::to_number)
                        .fold(f64::INFINITY, f64::min),
                    "max" => args
                        .iter()
                        .map(JsVal::to_number)
                        .fold(f64::NEG_INFINITY, f64::max),
                    _ => f64::NAN,
                }))
            }
            JsVal::Builtin("Array") => match method {
                "isArray" => Ok(JsVal::Bool(matches!(args.first(), Some(JsVal::Array(_))))),
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Builtin("Object") => match method {
                "keys" => {
                    if let Some(JsVal::Object(m)) = args.first() {
                        Ok(JsVal::Array(
                            m.keys().map(|k| JsVal::Str(k.clone())).collect(),
                        ))
                    } else {
                        Ok(JsVal::Array(Vec::new()))
                    }
                }
                "values" => {
                    if let Some(JsVal::Object(m)) = args.first() {
                        Ok(JsVal::Array(m.values().cloned().collect()))
                    } else {
                        Ok(JsVal::Array(Vec::new()))
                    }
                }
                "entries" => {
                    if let Some(JsVal::Object(m)) = args.first() {
                        Ok(JsVal::Array(
                            m.iter()
                                .map(|(k, v)| JsVal::Array(vec![JsVal::Str(k.clone()), v.clone()]))
                                .collect(),
                        ))
                    } else {
                        Ok(JsVal::Array(Vec::new()))
                    }
                }
                "assign" => {
                    let mut out = BTreeMap::new();
                    for a in args {
                        if let JsVal::Object(m) = a {
                            for (k, v) in m {
                                out.insert(k, v);
                            }
                        }
                    }
                    Ok(JsVal::Object(out))
                }
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Array(arr) => match method {
                "map" => {
                    let Some(cb) = args.first().cloned() else {
                        return Ok(JsVal::Array(Vec::new()));
                    };
                    let mut out = Vec::with_capacity(arr.len());
                    for (idx, item) in arr.into_iter().enumerate() {
                        out.push(self.call_value(
                            cb.clone(),
                            vec![item, JsVal::Number(idx as f64)],
                            depth + 1,
                        )?);
                    }
                    Ok(JsVal::Array(out))
                }
                "filter" => {
                    let Some(cb) = args.first().cloned() else {
                        return Ok(JsVal::Array(Vec::new()));
                    };
                    let mut out = Vec::new();
                    for (idx, item) in arr.into_iter().enumerate() {
                        if self
                            .call_value(
                                cb.clone(),
                                vec![item.clone(), JsVal::Number(idx as f64)],
                                depth + 1,
                            )?
                            .is_truthy()
                        {
                            out.push(item);
                        }
                    }
                    Ok(JsVal::Array(out))
                }
                "find" => {
                    let Some(cb) = args.first().cloned() else {
                        return Ok(JsVal::Undefined);
                    };
                    for (idx, item) in arr.into_iter().enumerate() {
                        if self
                            .call_value(
                                cb.clone(),
                                vec![item.clone(), JsVal::Number(idx as f64)],
                                depth + 1,
                            )?
                            .is_truthy()
                        {
                            return Ok(item);
                        }
                    }
                    Ok(JsVal::Undefined)
                }
                "flatMap" => {
                    let Some(cb) = args.first().cloned() else {
                        return Ok(JsVal::Array(Vec::new()));
                    };
                    let mut out = Vec::new();
                    for (idx, item) in arr.into_iter().enumerate() {
                        match self.call_value(
                            cb.clone(),
                            vec![item, JsVal::Number(idx as f64)],
                            depth + 1,
                        )? {
                            JsVal::Array(sub) => {
                                let next_len = out.len().saturating_add(sub.len());
                                self.check_array_len(next_len)?;
                                out.extend(sub);
                            }
                            other => {
                                self.check_array_len(out.len().saturating_add(1))?;
                                out.push(other);
                            }
                        }
                    }
                    Ok(JsVal::Array(out))
                }
                "reduce" => {
                    let Some(cb) = args.first().cloned() else {
                        return Ok(JsVal::Undefined);
                    };
                    let mut iter = arr.into_iter().enumerate();
                    let mut acc = if let Some(init) = args.get(1).cloned() {
                        init
                    } else if let Some((_, first)) = iter.next() {
                        first
                    } else {
                        return Ok(JsVal::Undefined);
                    };
                    for (idx, item) in iter {
                        acc = self.call_value(
                            cb.clone(),
                            vec![acc, item, JsVal::Number(idx as f64)],
                            depth + 1,
                        )?;
                    }
                    Ok(acc)
                }
                "slice" => {
                    let len = isize::try_from(arr.len()).unwrap_or(isize::MAX);
                    let norm = |raw: isize| -> usize {
                        if raw < 0 {
                            usize::try_from(len.saturating_add(raw).max(0)).unwrap_or(0)
                        } else {
                            usize::try_from(raw.min(len)).unwrap_or(arr.len())
                        }
                    };
                    let start = args
                        .first()
                        .filter(|v| !matches!(v, JsVal::Undefined))
                        .map(|v| norm(v.to_number() as isize))
                        .unwrap_or(0);
                    let end = args
                        .get(1)
                        .filter(|v| !matches!(v, JsVal::Undefined))
                        .map(|v| norm(v.to_number() as isize))
                        .unwrap_or(arr.len());
                    if start >= end {
                        Ok(JsVal::Array(Vec::new()))
                    } else {
                        self.check_array_len(end - start)?;
                        Ok(JsVal::Array(arr[start..end].to_vec()))
                    }
                }
                "concat" => {
                    let mut out = arr;
                    for a in args {
                        match a {
                            JsVal::Array(other) => {
                                let next_len = out.len().saturating_add(other.len());
                                self.check_array_len(next_len)?;
                                out.extend(other);
                            }
                            other => {
                                self.check_array_len(out.len().saturating_add(1))?;
                                out.push(other);
                            }
                        }
                    }
                    Ok(JsVal::Array(out))
                }
                "join" => {
                    let sep = args
                        .first()
                        .map(JsVal::to_js_string)
                        .unwrap_or_else(|| ",".to_owned());
                    let mut joined = String::new();
                    for (idx, item) in arr.iter().enumerate() {
                        if idx > 0 {
                            joined.push_str(&sep);
                        }
                        joined.push_str(&item.to_js_string());
                        self.check_string_len(joined.len())?;
                    }
                    Ok(JsVal::Str(joined))
                }
                "includes" => {
                    let target = args.first().cloned().unwrap_or(JsVal::Undefined);
                    Ok(JsVal::Bool(arr.iter().any(|x| x.strict_eq(&target))))
                }
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Str(s) => match method {
                "trim" => Ok(JsVal::Str(s.trim().to_owned())),
                "toLowerCase" => Ok(JsVal::Str(s.to_lowercase())),
                "toUpperCase" => Ok(JsVal::Str(s.to_uppercase())),
                "split" => {
                    let sep = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    let parts = if sep.is_empty() {
                        s.chars().map(|c| JsVal::Str(c.to_string())).collect()
                    } else {
                        s.split(&sep).map(|p| JsVal::Str(p.to_owned())).collect()
                    };
                    Ok(JsVal::Array(parts))
                }
                "replace" => {
                    let from = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    let to = args.get(1).map(JsVal::to_js_string).unwrap_or_default();
                    let est = s.len().saturating_add(to.len());
                    self.check_string_len(est)?;
                    Ok(JsVal::Str(s.replacen(&from, &to, 1)))
                }
                "replaceAll" => {
                    let from = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    let to = args.get(1).map(JsVal::to_js_string).unwrap_or_default();
                    if from.is_empty() {
                        let est = s.len().saturating_add(
                            s.chars().count().saturating_add(1).saturating_mul(to.len()),
                        );
                        self.check_string_len(est)?;
                    } else {
                        let hits = s.matches(&from).count();
                        let delta = to.len().saturating_sub(from.len());
                        let est = s.len().saturating_add(hits.saturating_mul(delta));
                        self.check_string_len(est)?;
                    }
                    Ok(JsVal::Str(s.replace(&from, &to)))
                }
                "includes" => {
                    let needle = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    Ok(JsVal::Bool(s.contains(&needle)))
                }
                "startsWith" => {
                    let needle = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    Ok(JsVal::Bool(s.starts_with(&needle)))
                }
                "endsWith" => {
                    let needle = args.first().map(JsVal::to_js_string).unwrap_or_default();
                    Ok(JsVal::Bool(s.ends_with(&needle)))
                }
                "slice" | "substring" => {
                    let chars: Vec<char> = s.chars().collect();
                    let len = isize::try_from(chars.len()).unwrap_or(isize::MAX);
                    let norm = |raw: isize| -> usize {
                        if raw < 0 {
                            usize::try_from(len.saturating_add(raw).max(0)).unwrap_or(0)
                        } else {
                            usize::try_from(raw.min(len)).unwrap_or(chars.len())
                        }
                    };
                    let start = args
                        .first()
                        .filter(|v| !matches!(v, JsVal::Undefined))
                        .map(|v| norm(v.to_number() as isize))
                        .unwrap_or(0);
                    let end = args
                        .get(1)
                        .filter(|v| !matches!(v, JsVal::Undefined))
                        .map(|v| norm(v.to_number() as isize))
                        .unwrap_or(chars.len());
                    if start >= end {
                        Ok(JsVal::Str(String::new()))
                    } else {
                        Ok(JsVal::Str(chars[start..end].iter().collect()))
                    }
                }
                _ => Ok(JsVal::Undefined),
            },
            JsVal::Number(n) => match method {
                "toString" => Ok(JsVal::Str(format_js_number(n))),
                "toFixed" => {
                    let digits = args
                        .first()
                        .map(|v| (v.to_number() as usize).min(20))
                        .unwrap_or(0);
                    Ok(JsVal::Str(format!("{n:.digits$}")))
                }
                _ => Ok(JsVal::Undefined),
            },
            _ => Ok(JsVal::Undefined),
        }
    }
}

/// RFC 2104 HMAC-MD5 using `md5::Md5`.
fn hmac_md5(key: &[u8], msg: &[u8]) -> Vec<u8> {
    const BLOCK_LEN: usize = 64;
    let mut key_block = [0u8; BLOCK_LEN];
    if key.len() > BLOCK_LEN {
        let digest = md5::Md5::digest(key);
        key_block[..16].copy_from_slice(&digest);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK_LEN];
    let mut opad = [0x5cu8; BLOCK_LEN];
    for i in 0..BLOCK_LEN {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = md5::Md5::new();
    inner.update(ipad);
    inner.update(msg);
    let inner_digest = inner.finalize();

    let mut outer = md5::Md5::new();
    outer.update(opad);
    outer.update(inner_digest);
    outer.finalize().to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pre_script_supports_postman_headers_add_variables_and_cryptojs() {
        let ctx = PreScriptContext {
            url: "https://api.example.com/v1/sales".to_owned(),
            method: "GET".to_owned(),
            headers: HashMap::new(),
            query: HashMap::new(),
            body: None,
            variables: HashMap::from([("secret".to_owned(), "k123".to_owned())]),
        };
        let script = r#"
            const secret = pm.variables.get("secret");
            pm.variables.set("region", "east");
            const sig = CryptoJS.HmacSHA256("hello", secret).toString(CryptoJS.enc.Hex);
            const md5Hex = CryptoJS.MD5("abc").toString();
            pm.request.headers.add({ key: "X-Sign", value: sig });
            pm.request.headers["X-Md5"] = md5Hex;
            pm.request.query["region"] = pm.variables.get("region");
        "#;
        let out = run_api_pre_script(script, ctx).expect("pre script runs");
        assert_eq!(
            out.headers.get("X-Md5").map(String::as_str),
            Some("900150983cd24fb0d6963f7d28e17f72")
        );
        assert_eq!(out.headers.get("X-Sign").map(String::len), Some(64));
        assert_eq!(out.query.get("region").map(String::as_str), Some("east"));
        assert_eq!(
            out.variables.get("region").map(String::as_str),
            Some("east")
        );
    }

    #[test]
    fn post_script_transforms_json_response_with_arrow_map_and_spread() {
        let input = PostScriptInput {
            status: 200,
            headers: HashMap::new(),
            body_text: r#"{"data":[{"name":"A","val":10},{"name":"B","val":20}]}"#.to_owned(),
            body_json: Some(serde_json::json!({
                "data": [{"name": "A", "val": 10}, {"name": "B", "val": 20}]
            })),
            variables: HashMap::new(),
        };
        let script = r#"
            const body = pm.response.json();
            return body.data
                .filter(row => row.val > 10)
                .map(row => ({ ...row, doubled: row.val * 2, postTransformed: true }));
        "#;
        let out = run_api_post_script(script, input).expect("post script runs");
        assert_eq!(
            out.transformed_payload,
            Some(serde_json::json!([{
                "name": "B",
                "val": 20,
                "doubled": 40,
                "postTransformed": true
            }]))
        );
    }

    #[test]
    fn script_budget_prevents_runaway_loops() {
        let input = PostScriptInput {
            status: 200,
            headers: HashMap::new(),
            body_text: "[]".to_owned(),
            body_json: Some(serde_json::json!((0..5000).collect::<Vec<i32>>())),
            variables: HashMap::new(),
        };
        let script = r#"
            const arr = pm.response.json();
            let s = 0;
            for (const x of arr) {
                for (const y of arr) {
                    s += x + y;
                }
            }
            return s;
        "#;
        assert!(run_api_post_script(script, input).is_err());
    }

    #[test]
    fn hardening_blocks_stack_overflow_oom_amplification_and_preserves_wordarray_and_push() {
        let empty_input = || PostScriptInput {
            status: 200,
            headers: HashMap::new(),
            body_text: "[]".to_owned(),
            body_json: Some(serde_json::json!([])),
            variables: HashMap::new(),
        };

        // 1. Deeply chained assignment & ternary must reject cleanly without stack overflow
        let deep_assign = format!("{}1", "a=".repeat(200));
        assert!(run_api_post_script(&deep_assign, empty_input()).is_err());
        let deep_ternary = format!("{}0", "1?1:".repeat(200));
        assert!(run_api_post_script(&deep_ternary, empty_input()).is_err());

        // 2. Recursive block arrow must hit depth limit instead of resetting depth to 0
        let rec_block = "const f = (x) => { return f(x); }; return f(1);";
        let rec_err = run_api_post_script(rec_block, empty_input())
            .expect_err("recursive block arrow must fail on depth");
        assert!(
            rec_err.contains("depth"),
            "expected depth error, got: {rec_err}"
        );

        // 3. Exponential array/string amplification must fail fast on memory cap
        let oom_arr = r#"
            let a = [1, 2, 3, 4, 5, 6, 7, 8];
            a = a.concat(a); a = a.concat(a); a = a.concat(a); a = a.concat(a);
            a = a.concat(a); a = a.concat(a); a = a.concat(a); a = a.concat(a);
            a = a.concat(a); a = a.concat(a); a = a.concat(a); a = a.concat(a);
            return a.length;
        "#;
        assert!(run_api_post_script(oom_arr, empty_input()).is_err());

        let oom_str = r#"
            let s = "aaaaaaaaaaaaaaaa";
            s += s; s += s; s += s; s += s; s += s; s += s; s += s; s += s;
            s += s; s += s; s += s; s += s; s += s; s += s; s += s; s += s;
            return s.length;
        "#;
        assert!(run_api_post_script(oom_str, empty_input()).is_err());

        // 4. Malformed UTF-8/template escapes must never panic
        for bad in [
            r#"`${"a\"`"#,
            r#"`${"中\`}""#,
            r#"`${`nested}`}`"#,
            r#"`${1 + 2; bad}`"#,
        ] {
            let _ = run_api_post_script(bad, empty_input());
        }

        // 5. Case-insensitive header upsert deduplicates existing keys
        let ctx = PreScriptContext {
            url: "https://api.example.com".to_owned(),
            method: "GET".to_owned(),
            headers: HashMap::from([("X-Token".to_owned(), "old".to_owned())]),
            query: HashMap::new(),
            body: None,
            variables: HashMap::new(),
        };
        let pre_out = run_api_pre_script(
            r#"
            pm.request.headers.upsert({ key: "x-token", value: "new" });
            const rawKey = CryptoJS.enc.Base64.parse("a2V5");
            const hmac = CryptoJS.HmacSHA256("msg", rawKey).toString(CryptoJS.enc.Hex);
            const hexRoundtrip = CryptoJS.enc.Utf8.stringify(CryptoJS.enc.Hex.parse("616263"));
            pm.request.headers.add({ key: "X-Hmac", value: hmac });
            pm.request.headers["X-Rt"] = hexRoundtrip;
            "#,
            ctx,
        )
        .expect("pre script with WordArray key & case-insensitive upsert");
        assert_eq!(pre_out.headers.len(), 3);
        assert_eq!(
            pre_out.headers.get("x-token").map(String::as_str),
            Some("new")
        );
        assert!(!pre_out.headers.contains_key("X-Token"));
        assert_eq!(pre_out.headers.get("X-Rt").map(String::as_str), Some("abc"));
        // HMAC-SHA256("msg", b"key") == 2d93cbc1be167bcb1637a4a23cbff01a7878f0c50ee833954ea5221bb1b8c628
        assert_eq!(
            pre_out.headers.get("X-Hmac").map(String::as_str),
            Some("2d93cbc1be167bcb1637a4a23cbff01a7878f0c50ee833954ea5221bb1b8c628")
        );

        // 6. Array.push inside for..of and slice(1, undefined)
        let post_out = run_api_post_script(
            r#"
            const out = [];
            for (const x of [1, 2, 3].slice(1, undefined)) {
                out.push(x * 10);
            }
            return out;
            "#,
            empty_input(),
        )
        .expect("push + slice(1, undefined)");
        assert_eq!(
            post_out.transformed_payload,
            Some(serde_json::json!([20, 30]))
        );
    }
}
