//! DTRT 8-byte aligned transport framing, adaptive LZ4 block compression, and DTDF v2
//! zero-copy telemetry / columnar table helpers shared across `digitaltwin-api`,
//! `digitaltwin-web` (WASM), and `digitaltwin-player` (native).

use std::{borrow::Cow, error::Error, fmt};

use flatbuffers::{FlatBufferBuilder, VerifierOptions};

use crate::data_feed_generated as df_wire;

/// DTRT framing protocol version encoded in bits `0..=3` of byte 0.
pub const DTRT_VERSION: u8 = 2;
/// Fixed DTRT header length in bytes (preserves 8-byte alignment for uncompressed DTDF payloads).
pub const DTRT_HEADER_LEN: usize = 8;
/// Header flag indicating `lz4_flex::block::compress_prepend_size` payload compression.
pub const DTRT_FLAG_LZ4: u8 = 0x10;
/// Header flag indicating an incremental delta frame.
pub const DTRT_FLAG_DELTA: u8 = 0x20;
/// Header flag marking a frame as safe to drop/coalesce under slow-client backpressure.
pub const DTRT_FLAG_DROP_ELIGIBLE: u8 = 0x40;
/// Mask of all recognized DTRT flag bits (`bits 4..=6`).
pub const DTRT_KNOWN_FLAGS: u8 = DTRT_FLAG_LZ4 | DTRT_FLAG_DELTA | DTRT_FLAG_DROP_ELIGIBLE;
/// Hard cap on raw (decompressed) DTDF frame size (16 MiB) to block decompression bombs.
pub const MAX_RAW_FRAME_BYTES: usize = 16 * 1024 * 1024;
/// Minimum payload size in bytes before adaptive LZ4 compression is considered.
pub const LZ4_MIN_BYTES: usize = 1024;
/// Maximum compressed/raw percentage (`< 85%`) required to keep LZ4 compression.
const LZ4_SAVINGS_NUMERATOR: usize = 85;
const LZ4_SAVINGS_DENOMINATOR: usize = 100;
/// WebSocket subprotocol negotiated for DTDF v2 binary framing.
pub const REALTIME_WS_SUBPROTOCOL: &str = "dtdf.v2";
/// Expected byte size of a `TwinPoseSample` FlatBuffers struct.
pub const TWIN_POSE_SAMPLE_BYTES: usize = 56;
/// Expected byte size of a `TwinMetricSample` FlatBuffers struct.
pub const TWIN_METRIC_SAMPLE_BYTES: usize = 32;

const FNV1A_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV1A_PRIME: u64 = 0x0100_0000_01b3;

/// Strongly-typed 64-bit FNV-1a hash identifying a 3D scene node (`"slot_id::node_id"` or `"node_id"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub struct NodeHash(pub u64);

impl NodeHash {
    /// Computes the canonical [`NodeHash`] for `(slot_id, node_id)`.
    #[must_use]
    pub const fn from_slot_node(slot_id: &str, node_id: &str) -> Self {
        Self(intern_node_hash64(slot_id, node_id))
    }

    /// Returns the raw 64-bit integer value.
    #[must_use]
    pub const fn as_u64(self) -> u64 {
        self.0
    }
}

impl From<u64> for NodeHash {
    fn from(value: u64) -> Self {
        Self(value)
    }
}

impl From<NodeHash> for u64 {
    fn from(value: NodeHash) -> Self {
        value.0
    }
}

impl fmt::Display for NodeHash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "0x{:016x}", self.0)
    }
}

impl fmt::LowerHex for NodeHash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::LowerHex::fmt(&self.0, f)
    }
}

/// Strongly-typed 64-bit FNV-1a hash identifying a telemetry metric name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub struct MetricHash(pub u64);

impl MetricHash {
    /// Computes the canonical [`MetricHash`] for `metric`.
    #[must_use]
    pub const fn from_name(metric: &str) -> Self {
        Self(intern_hash64(metric))
    }

    /// Returns the raw 64-bit integer value.
    #[must_use]
    pub const fn as_u64(self) -> u64 {
        self.0
    }
}

impl From<u64> for MetricHash {
    fn from(value: u64) -> Self {
        Self(value)
    }
}

impl From<MetricHash> for u64 {
    fn from(value: MetricHash) -> Self {
        value.0
    }
}

impl fmt::Display for MetricHash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "0x{:016x}", self.0)
    }
}

impl fmt::LowerHex for MetricHash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::LowerHex::fmt(&self.0, f)
    }
}

/// Monotonic 64-bit logical stream sequence number carried inside DTDF payloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
pub struct StreamSeq(pub u64);

impl StreamSeq {
    /// Returns the raw 64-bit integer value.
    #[must_use]
    pub const fn as_u64(self) -> u64 {
        self.0
    }

    /// Returns the low 16 bits as a [`FrameSeq16`] header counter.
    #[must_use]
    pub const fn low16(self) -> FrameSeq16 {
        FrameSeq16((self.0 & 0xffff) as u16)
    }

    /// Returns the next saturating sequence value.
    #[must_use]
    pub const fn next(self) -> Self {
        Self(self.0.saturating_add(1))
    }
}

impl From<u64> for StreamSeq {
    fn from(value: u64) -> Self {
        Self(value)
    }
}

impl From<StreamSeq> for u64 {
    fn from(value: StreamSeq) -> Self {
        value.0
    }
}

impl fmt::Display for StreamSeq {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(&self.0, f)
    }
}

/// Wrapping 16-bit per-lane sequence counter stored in the DTRT 8-byte frame header.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct FrameSeq16(pub u16);

impl FrameSeq16 {
    /// Returns the raw 16-bit integer value.
    #[must_use]
    pub const fn as_u16(self) -> u16 {
        self.0
    }

    /// Returns `true` when `self` is strictly newer than `current` in modulo-65536 arithmetic.
    #[must_use]
    pub const fn is_newer_than(self, current: Self) -> bool {
        is_seq_newer_u16(self.0, current.0)
    }

    /// Advances the counter by 1 modulo 65536.
    #[must_use]
    pub const fn next_wrapping(self) -> Self {
        Self(self.0.wrapping_add(1))
    }
}

impl From<u16> for FrameSeq16 {
    fn from(value: u16) -> Self {
        Self(value)
    }
}

impl From<FrameSeq16> for u16 {
    fn from(value: FrameSeq16) -> Self {
        value.0
    }
}

impl fmt::Display for FrameSeq16 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(&self.0, f)
    }
}

/// Safe, 8-byte-aligned owned byte buffer suitable for zero-copy DTDF v2 payload inspection.
///
/// Backed by `Vec<u64>` so alignment to 8 bytes is guaranteed in 100% safe Rust across native
/// and `wasm32-unknown-unknown` targets.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AlignedBytes {
    words: Vec<u64>,
    len: usize,
}

impl AlignedBytes {
    /// Copies `src` into an 8-byte-aligned owned buffer.
    #[must_use]
    pub fn from_slice(src: &[u8]) -> Self {
        let len = src.len();
        let word_count = len.div_ceil(8);
        let mut words = Vec::with_capacity(word_count);
        let (chunks, rem) = src.as_chunks::<8>();
        for chunk in chunks {
            words.push(u64::from_ne_bytes(*chunk));
        }
        if !rem.is_empty() {
            let mut tail = [0u8; 8];
            tail[..rem.len()].copy_from_slice(rem);
            words.push(u64::from_ne_bytes(tail));
        }
        Self { words, len }
    }

    /// Returns the exact payload byte length.
    #[must_use]
    pub const fn len(&self) -> usize {
        self.len
    }

    /// Returns `true` when the buffer contains zero bytes.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Returns the buffer contents as a contiguous byte slice starting on an 8-byte boundary.
    #[must_use]
    pub fn as_slice(&self) -> &[u8] {
        let ptr = self.words.as_ptr().cast::<u8>();
        // SAFETY: `self.words` holds `self.len.div_ceil(8)` fully initialized `u64` values,
        // so `self.len <= self.words.len() * 8` bytes starting at `ptr` are valid and initialized
        // for reading for the lifetime of `&self`.
        unsafe { std::slice::from_raw_parts(ptr, self.len) }
    }
}

impl std::ops::Deref for AlignedBytes {
    type Target = [u8];

    fn deref(&self) -> &Self::Target {
        self.as_slice()
    }
}

impl AsRef<[u8]> for AlignedBytes {
    fn as_ref(&self) -> &[u8] {
        self.as_slice()
    }
}

/// Logical multiplex lane carried in byte 1 of a DTRT frame header.
#[repr(u8)]
#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DtrtLane {
    /// Handshake, subscriptions, heartbeats, and publication hot-reload notices.
    Control = 0,
    /// Columnar table snapshots, appends, upserts, and clears.
    TableData = 1,
    /// High-frequency 3D pose and metric telemetry frames.
    Telemetry3d = 2,
    /// Cross-device remote-control room frames.
    RemoteRoom = 3,
    /// Reverse control action requests and acknowledgements.
    Writeback = 4,
}

impl DtrtLane {
    /// Returns the wire byte representation of this lane.
    #[must_use]
    pub const fn as_u8(self) -> u8 {
        self as u8
    }
}

impl TryFrom<u8> for DtrtLane {
    type Error = RealtimeWireError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::Control),
            1 => Ok(Self::TableData),
            2 => Ok(Self::Telemetry3d),
            3 => Ok(Self::RemoteRoom),
            4 => Ok(Self::Writeback),
            other => Err(RealtimeWireError::UnknownLane(other)),
        }
    }
}

/// 8-byte little-endian DTRT transport frame header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DtrtHeader {
    /// Bitmask of `DTRT_FLAG_*` flags (version nibble excluded).
    pub flags: u8,
    /// Logical channel lane.
    pub lane: DtrtLane,
    /// Low 16 bits of the per-lane monotonic sequence counter.
    pub seq_low16: u16,
    /// Byte length of the payload immediately following the 8-byte header.
    pub payload_len: u32,
}

impl DtrtHeader {
    /// Encodes this header into its 8-byte little-endian wire layout.
    #[must_use]
    pub const fn encode(self) -> [u8; DTRT_HEADER_LEN] {
        let ver_flags = (DTRT_VERSION & 0x0f) | (self.flags & DTRT_KNOWN_FLAGS);
        let [seq_lo, seq_hi] = self.seq_low16.to_le_bytes();
        let [len0, len1, len2, len3] = self.payload_len.to_le_bytes();
        [
            ver_flags,
            self.lane.as_u8(),
            seq_lo,
            seq_hi,
            len0,
            len1,
            len2,
            len3,
        ]
    }

    /// Decodes and validates an 8-byte DTRT frame header from the start of `bytes`.
    ///
    /// # Errors
    /// Returns [`RealtimeWireError`] if the slice is shorter than 8 bytes, uses an unsupported
    /// version, sets unknown flag bits, specifies an unknown lane, or declares a payload length
    /// exceeding [`MAX_RAW_FRAME_BYTES`].
    pub fn decode(bytes: &[u8]) -> Result<Self, RealtimeWireError> {
        if bytes.len() < DTRT_HEADER_LEN {
            return Err(RealtimeWireError::TruncatedHeader {
                actual: bytes.len(),
            });
        }
        let ver_flags = bytes[0];
        let version = ver_flags & 0x0f;
        if version != DTRT_VERSION {
            return Err(RealtimeWireError::UnsupportedVersion(version));
        }
        let flags = ver_flags & 0xf0;
        if (flags & !DTRT_KNOWN_FLAGS) != 0 {
            return Err(RealtimeWireError::UnknownFlags(flags));
        }
        let lane = DtrtLane::try_from(bytes[1])?;
        let seq_low16 = u16::from_le_bytes([bytes[2], bytes[3]]);
        let payload_len = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
        let payload_len_usize =
            usize::try_from(payload_len).map_err(|_| RealtimeWireError::PayloadTooLarge {
                size: usize::MAX,
                max: MAX_RAW_FRAME_BYTES,
            })?;
        // Compressed payloads may rarely sit slightly above MAX_RAW_FRAME_BYTES on random input,
        // though adaptive LZ4 skips non-shrinking outputs. Reject anything > MAX_RAW_FRAME_BYTES.
        if payload_len_usize > MAX_RAW_FRAME_BYTES {
            return Err(RealtimeWireError::PayloadTooLarge {
                size: payload_len_usize,
                max: MAX_RAW_FRAME_BYTES,
            });
        }
        Ok(Self {
            flags,
            lane,
            seq_low16,
            payload_len,
        })
    }

    /// Returns `true` when the payload is compressed with size-prepended LZ4 block format.
    #[must_use]
    pub const fn is_lz4(self) -> bool {
        (self.flags & DTRT_FLAG_LZ4) != 0
    }

    /// Returns `true` when the frame carries an incremental delta payload.
    #[must_use]
    pub const fn is_delta(self) -> bool {
        (self.flags & DTRT_FLAG_DELTA) != 0
    }

    /// Returns `true` when the sender may drop or coalesce this frame under backpressure.
    #[must_use]
    pub const fn is_drop_eligible(self) -> bool {
        (self.flags & DTRT_FLAG_DROP_ELIGIBLE) != 0
    }
}

/// Errors produced when framing, decompressing, or verifying DTRT / DTDF v2 buffers.
#[derive(Debug)]
#[non_exhaustive]
pub enum RealtimeWireError {
    /// Input slice is shorter than [`DTRT_HEADER_LEN`].
    TruncatedHeader { actual: usize },
    /// Header protocol version does not equal [`DTRT_VERSION`].
    UnsupportedVersion(u8),
    /// Header contains reserved/unknown flag bits.
    UnknownFlags(u8),
    /// Header lane byte does not map to a known [`DtrtLane`].
    UnknownLane(u8),
    /// Trailing frame length does not match `header.payload_len`.
    PayloadLengthMismatch { expected: usize, actual: usize },
    /// Raw or declared uncompressed payload exceeds [`MAX_RAW_FRAME_BYTES`].
    PayloadTooLarge { size: usize, max: usize },
    /// LZ4-compressed frame lacks a valid 4-byte little-endian size prefix.
    InvalidLz4Header,
    /// `lz4_flex` rejected the compressed payload.
    Lz4Decompress(String),
    /// Payload lacks the `DTDF` FlatBuffers file identifier.
    WrongIdentifier,
    /// FlatBuffers verifier rejected the envelope layout.
    InvalidFlatbuffer(flatbuffers::InvalidFlatbuffer),
    /// Verified envelope had a different `DataFeedKind` than required.
    UnexpectedKind {
        expected: df_wire::DataFeedKind,
        actual: df_wire::DataFeedKind,
    },
}

impl fmt::Display for RealtimeWireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TruncatedHeader { actual } => {
                write!(
                    f,
                    "truncated DTRT header: expected {DTRT_HEADER_LEN} bytes, got {actual}"
                )
            }
            Self::UnsupportedVersion(v) => write!(f, "unsupported DTRT version: {v}"),
            Self::UnknownFlags(flags) => write!(f, "unknown DTRT flags: 0x{flags:02x}"),
            Self::UnknownLane(lane) => write!(f, "unknown DTRT lane: {lane}"),
            Self::PayloadLengthMismatch { expected, actual } => {
                write!(
                    f,
                    "DTRT payload length mismatch: expected {expected} bytes, got {actual}"
                )
            }
            Self::PayloadTooLarge { size, max } => {
                write!(f, "DTRT payload size {size} exceeds limit {max}")
            }
            Self::InvalidLz4Header => f.write_str("invalid LZ4 size-prepended header"),
            Self::Lz4Decompress(msg) => write!(f, "LZ4 decompression failed: {msg}"),
            Self::WrongIdentifier => f.write_str("expected a DTDF FlatBuffers payload"),
            Self::InvalidFlatbuffer(err) => write!(f, "invalid DTDF FlatBuffer: {err}"),
            Self::UnexpectedKind { expected, actual } => {
                write!(
                    f,
                    "unexpected DTDF kind: expected {expected:?}, got {actual:?}"
                )
            }
        }
    }
}

impl Error for RealtimeWireError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::InvalidFlatbuffer(err) => Some(err),
            _ => None,
        }
    }
}

/// Returns `true` when `candidate` is strictly newer than `current` in modulo-65536 arithmetic.
#[must_use]
pub const fn is_seq_newer_u16(candidate: u16, current: u16) -> bool {
    let diff = candidate.wrapping_sub(current);
    diff != 0 && diff < 0x8000
}

/// Computes the deterministic 64-bit FNV-1a hash of a UTF-8 string.
#[must_use]
pub const fn intern_hash64(input: &str) -> u64 {
    fnv1a_update(FNV1A_OFFSET_BASIS, input.as_bytes())
}

/// Computes the canonical 64-bit hash for a 3D node identifier (`"slot_id::node_id"` or `"node_id"`).
#[must_use]
pub const fn intern_node_hash64(slot_id: &str, node_id: &str) -> u64 {
    if slot_id.is_empty() {
        return intern_hash64(node_id);
    }
    let h = fnv1a_update(FNV1A_OFFSET_BASIS, slot_id.as_bytes());
    let h = fnv1a_update(h, b"::");
    fnv1a_update(h, node_id.as_bytes())
}

/// Updates an existing 64-bit FNV-1a hash state with raw bytes (useful for columnar content hashes).
#[must_use]
pub const fn fnv1a_update(mut hash: u64, bytes: &[u8]) -> u64 {
    let mut i = 0;
    while i < bytes.len() {
        hash ^= bytes[i] as u64;
        hash = hash.wrapping_mul(FNV1A_PRIME);
        i += 1;
    }
    hash
}

/// Initial FNV-1a 64-bit basis value for incremental content hashing.
#[must_use]
pub const fn fnv1a_init() -> u64 {
    FNV1A_OFFSET_BASIS
}

/// Returns FlatBuffers verifier options bounded to [`MAX_RAW_FRAME_BYTES`].
#[must_use]
pub const fn dtdf_v2_verifier_options() -> VerifierOptions {
    VerifierOptions {
        max_depth: 64,
        max_tables: 200_000,
        max_apparent_size: MAX_RAW_FRAME_BYTES,
        ignore_missing_null_terminator: false,
    }
}

/// Verifies that `bytes` starts with the `DTDF` identifier and passes FlatBuffers verification.
///
/// # Errors
/// Returns [`RealtimeWireError::WrongIdentifier`] or [`RealtimeWireError::InvalidFlatbuffer`].
pub fn verify_dtdf_envelope(
    bytes: &[u8],
) -> Result<df_wire::DataFeedEnvelope<'_>, RealtimeWireError> {
    const MIN_LEN: usize = flatbuffers::SIZE_UOFFSET + flatbuffers::FILE_IDENTIFIER_LENGTH;
    if bytes.len() < MIN_LEN || !df_wire::data_feed_envelope_buffer_has_identifier(bytes) {
        return Err(RealtimeWireError::WrongIdentifier);
    }
    df_wire::root_as_data_feed_envelope_with_opts(&dtdf_v2_verifier_options(), bytes)
        .map_err(RealtimeWireError::InvalidFlatbuffer)
}

/// Encodes a DTDF payload into an 8-byte-aligned DTRT frame, adaptively compressing with LZ4
/// when `allow_lz4` is `true`, `lane != DtrtLane::Telemetry3d`, `payload.len() >= 1024`,
/// and compressed output is strictly smaller than 85% of the raw size.
///
/// Any `DTRT_FLAG_LZ4` bit passed in `flags` is ignored and computed strictly from whether
/// compression was actually applied.
///
/// # Errors
/// Returns [`RealtimeWireError::PayloadTooLarge`] if `payload.len() > MAX_RAW_FRAME_BYTES`.
pub fn encode_dtrt_frame(
    lane: DtrtLane,
    seq_low16: u16,
    flags: u8,
    dtdf_payload: &[u8],
    allow_lz4: bool,
) -> Result<Vec<u8>, RealtimeWireError> {
    if dtdf_payload.len() > MAX_RAW_FRAME_BYTES {
        return Err(RealtimeWireError::PayloadTooLarge {
            size: dtdf_payload.len(),
            max: MAX_RAW_FRAME_BYTES,
        });
    }
    let clean_flags = flags & DTRT_KNOWN_FLAGS & !DTRT_FLAG_LZ4;
    let compressed_opt =
        if allow_lz4 && lane != DtrtLane::Telemetry3d && dtdf_payload.len() >= LZ4_MIN_BYTES {
            let compressed = lz4_flex::block::compress_prepend_size(dtdf_payload);
            let lhs = compressed.len().saturating_mul(LZ4_SAVINGS_DENOMINATOR);
            let rhs = dtdf_payload.len().saturating_mul(LZ4_SAVINGS_NUMERATOR);
            if lhs < rhs && compressed.len() <= MAX_RAW_FRAME_BYTES {
                Some(compressed)
            } else {
                None
            }
        } else {
            None
        };

    let (body, final_flags): (&[u8], u8) = match compressed_opt.as_deref() {
        Some(compressed) => (compressed, clean_flags | DTRT_FLAG_LZ4),
        None => (dtdf_payload, clean_flags),
    };
    let payload_len =
        u32::try_from(body.len()).map_err(|_| RealtimeWireError::PayloadTooLarge {
            size: body.len(),
            max: MAX_RAW_FRAME_BYTES,
        })?;
    let header = DtrtHeader {
        flags: final_flags,
        lane,
        seq_low16,
        payload_len,
    };
    let mut out = Vec::with_capacity(DTRT_HEADER_LEN + body.len());
    out.extend_from_slice(&header.encode());
    out.extend_from_slice(body);
    Ok(out)
}

/// Decodes a complete DTRT datagram/WebSocket frame without copying uncompressed payloads.
///
/// # Errors
/// Returns [`RealtimeWireError`] for malformed headers, length mismatches, oversized raw or
/// declared LZ4 sizes, or corrupted LZ4 payloads.
pub fn decode_dtrt_frame(frame: &[u8]) -> Result<(DtrtHeader, Cow<'_, [u8]>), RealtimeWireError> {
    let header = DtrtHeader::decode(frame)?;
    let expected =
        usize::try_from(header.payload_len).map_err(|_| RealtimeWireError::PayloadTooLarge {
            size: usize::MAX,
            max: MAX_RAW_FRAME_BYTES,
        })?;
    let body = &frame[DTRT_HEADER_LEN..];
    if body.len() != expected {
        return Err(RealtimeWireError::PayloadLengthMismatch {
            expected,
            actual: body.len(),
        });
    }
    let payload = decode_body(header, body)?;
    Ok((header, payload))
}

/// Decodes a DTRT frame and guarantees the returned DTDF payload starts on an 8-byte boundary.
///
/// # Errors
/// Returns [`RealtimeWireError`] for malformed headers, length mismatches, oversized raw or
/// declared LZ4 sizes, or corrupted LZ4 payloads.
pub fn decode_dtrt_frame_aligned(
    frame: &[u8],
) -> Result<(DtrtHeader, AlignedBytes), RealtimeWireError> {
    let (header, payload) = decode_dtrt_frame(frame)?;
    Ok((header, AlignedBytes::from_slice(&payload)))
}

/// Result of successfully decoding a framed DTRT message from a byte stream prefix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedStreamFrame<'a> {
    /// Decoded 8-byte frame header.
    pub header: DtrtHeader,
    /// Borrowed (zero-copy when uncompressed) or decompressed DTDF payload.
    pub payload: Cow<'a, [u8]>,
    /// Total number of bytes consumed from the input buffer (`8 + header.payload_len`).
    pub consumed: usize,
}

/// Attempts to decode the next DTRT frame from the front of a byte stream buffer.
///
/// Returns `Ok(None)` when fewer bytes than a full header or full frame have arrived.
/// When `Ok(Some(frame))` is returned, the caller should advance its stream buffer by
/// `frame.consumed` bytes.
///
/// # Errors
/// Returns [`RealtimeWireError`] for invalid headers, oversized lengths, or corrupted LZ4 data.
pub fn decode_dtrt_stream_prefix(
    buf: &[u8],
) -> Result<Option<DecodedStreamFrame<'_>>, RealtimeWireError> {
    if buf.len() < DTRT_HEADER_LEN {
        return Ok(None);
    }
    let header = DtrtHeader::decode(buf)?;
    let payload_len =
        usize::try_from(header.payload_len).map_err(|_| RealtimeWireError::PayloadTooLarge {
            size: usize::MAX,
            max: MAX_RAW_FRAME_BYTES,
        })?;
    let total =
        DTRT_HEADER_LEN
            .checked_add(payload_len)
            .ok_or(RealtimeWireError::PayloadTooLarge {
                size: usize::MAX,
                max: MAX_RAW_FRAME_BYTES,
            })?;
    if buf.len() < total {
        return Ok(None);
    }
    let body = &buf[DTRT_HEADER_LEN..total];
    let payload = decode_body(header, body)?;
    Ok(Some(DecodedStreamFrame {
        header,
        payload,
        consumed: total,
    }))
}

fn decode_body(header: DtrtHeader, body: &[u8]) -> Result<Cow<'_, [u8]>, RealtimeWireError> {
    if !header.is_lz4() {
        return Ok(Cow::Borrowed(body));
    }
    if body.len() < 4 {
        return Err(RealtimeWireError::InvalidLz4Header);
    }
    let declared_len = usize::try_from(u32::from_le_bytes([body[0], body[1], body[2], body[3]]))
        .map_err(|_| RealtimeWireError::PayloadTooLarge {
            size: usize::MAX,
            max: MAX_RAW_FRAME_BYTES,
        })?;
    if declared_len > MAX_RAW_FRAME_BYTES {
        return Err(RealtimeWireError::PayloadTooLarge {
            size: declared_len,
            max: MAX_RAW_FRAME_BYTES,
        });
    }
    let max_expanded = (body.len() - 4).saturating_mul(256).saturating_add(64);
    if declared_len > max_expanded {
        return Err(RealtimeWireError::InvalidLz4Header);
    }
    let decompressed = lz4_flex::block::decompress_size_prepended(body)
        .map_err(|err| RealtimeWireError::Lz4Decompress(err.to_string()))?;
    if decompressed.len() > MAX_RAW_FRAME_BYTES {
        return Err(RealtimeWireError::PayloadTooLarge {
            size: decompressed.len(),
            max: MAX_RAW_FRAME_BYTES,
        });
    }
    Ok(Cow::Owned(decompressed))
}

/// Owned 3D node pose patch convertible 1:1 into a 56-byte `TwinPoseSample` struct.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TwinPoseInput {
    pub node_hash: u64,
    pub patch_mask: u32,
    pub state_hash_low32: u32,
    pub position: [f32; 3],
    pub rotation_deg: [f32; 3],
    pub scale: [f32; 3],
    pub opacity: f32,
}

impl TwinPoseInput {
    /// Packs this pose patch into the generated 56-byte FlatBuffers struct.
    #[must_use]
    pub fn to_wire(self) -> df_wire::TwinPoseSample {
        df_wire::TwinPoseSample::new(
            self.node_hash,
            self.patch_mask,
            self.state_hash_low32,
            self.position[0],
            self.position[1],
            self.position[2],
            self.rotation_deg[0],
            self.rotation_deg[1],
            self.rotation_deg[2],
            self.scale[0],
            self.scale[1],
            self.scale[2],
            self.opacity,
        )
    }
}

/// Owned metric sample convertible 1:1 into a 32-byte `TwinMetricSample` struct.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TwinMetricInput {
    pub node_hash: u64,
    pub metric_hash: u64,
    pub timestamp_ms: u64,
    pub value: f64,
}

impl TwinMetricInput {
    /// Packs this metric sample into the generated 32-byte FlatBuffers struct.
    #[must_use]
    pub fn to_wire(self) -> df_wire::TwinMetricSample {
        df_wire::TwinMetricSample::new(
            self.node_hash,
            self.metric_hash,
            self.timestamp_ms,
            self.value,
        )
    }
}

/// Encodes a `TwinTelemetryFrame` envelope carrying fixed-size zero-copy pose/metric structs.
#[must_use]
pub fn encode_twin_telemetry_frame(
    source_id: &str,
    sequence: u64,
    timestamp_ms: u64,
    dict_generation: u64,
    poses: &[TwinPoseInput],
    metrics: &[TwinMetricInput],
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(
        128 + poses.len() * TWIN_POSE_SAMPLE_BYTES + metrics.len() * TWIN_METRIC_SAMPLE_BYTES,
    );
    let source_off = fbb.create_string(source_id);
    let poses_vec = (!poses.is_empty()).then(|| {
        let packed: Vec<_> = poses.iter().copied().map(TwinPoseInput::to_wire).collect();
        fbb.create_vector(&packed)
    });
    let metrics_vec = (!metrics.is_empty()).then(|| {
        let packed: Vec<_> = metrics
            .iter()
            .copied()
            .map(TwinMetricInput::to_wire)
            .collect();
        fbb.create_vector(&packed)
    });
    let frame = df_wire::TwinTelemetryFrame::create(
        &mut fbb,
        &df_wire::TwinTelemetryFrameArgs {
            source_id: Some(source_off),
            sequence,
            timestamp_ms,
            dict_generation,
            poses: poses_vec,
            metrics: metrics_vec,
        },
    );
    finish_envelope(
        &mut fbb,
        df_wire::DataFeedKind::TwinTelemetryFrame,
        |args| {
            args.twin_telemetry = Some(frame);
        },
    )
}

/// Splits a `TwinTelemetryFrame` into one or more DTRT-framed, uncompressed, drop-eligible
/// packets whose individual wire sizes do not exceed `max_datagram_bytes`.
///
/// Each packet receives a consecutive wrapping [`FrameSeq16`] starting from `first_seq_low16`.
///
/// # Errors
/// Returns [`RealtimeWireError::PayloadTooLarge`] if `max_datagram_bytes` cannot fit even a
/// single pose or metric sample for `source_id`.
#[allow(clippy::too_many_arguments)]
pub fn split_twin_telemetry_for_mtu(
    source_id: &str,
    sequence: StreamSeq,
    timestamp_ms: u64,
    dict_generation: u64,
    poses: &[TwinPoseInput],
    metrics: &[TwinMetricInput],
    max_datagram_bytes: usize,
    first_seq_low16: FrameSeq16,
) -> Result<Vec<Vec<u8>>, RealtimeWireError> {
    if poses.is_empty() && metrics.is_empty() {
        return Ok(Vec::new());
    }
    let encode_chunk =
        |seq_low: FrameSeq16, pose_chunk: &[TwinPoseInput], metric_chunk: &[TwinMetricInput]| {
            let dtdf = encode_twin_telemetry_frame(
                source_id,
                sequence.as_u64(),
                timestamp_ms,
                dict_generation,
                pose_chunk,
                metric_chunk,
            );
            encode_dtrt_frame(
                DtrtLane::Telemetry3d,
                seq_low.as_u16(),
                DTRT_FLAG_DROP_ELIGIBLE,
                &dtdf,
                false,
            )
        };

    let mut out = Vec::new();
    let mut seq_low = first_seq_low16;
    let mut p_idx = 0usize;
    let mut m_idx = 0usize;

    // Fast path: try packing everything into a single datagram first.
    let single = encode_chunk(seq_low, poses, metrics)?;
    if single.len() <= max_datagram_bytes {
        out.push(single);
        return Ok(out);
    }

    // Reserve conservative overhead for DTRT header + DTDF envelope + source_id string.
    let overhead = DTRT_HEADER_LEN + 160 + source_id.len().div_ceil(8) * 8;
    let usable = max_datagram_bytes.saturating_sub(overhead);

    while p_idx < poses.len() || m_idx < metrics.len() {
        let p_rem = poses.len() - p_idx;
        let m_rem = metrics.len() - m_idx;

        let mut p_take = if p_rem > 0 {
            (usable / TWIN_POSE_SAMPLE_BYTES).clamp(1, p_rem)
        } else {
            0
        };
        let used_by_poses = p_take.saturating_mul(TWIN_POSE_SAMPLE_BYTES);
        let mut m_take = if m_rem > 0 {
            let left = usable.saturating_sub(used_by_poses);
            if p_take == 0 {
                (left / TWIN_METRIC_SAMPLE_BYTES).clamp(1, m_rem)
            } else {
                (left / TWIN_METRIC_SAMPLE_BYTES).min(m_rem)
            }
        } else {
            0
        };

        loop {
            let frame = encode_chunk(
                seq_low,
                &poses[p_idx..p_idx + p_take],
                &metrics[m_idx..m_idx + m_take],
            )?;
            if frame.len() <= max_datagram_bytes {
                out.push(frame);
                p_idx += p_take;
                m_idx += m_take;
                seq_low = seq_low.next_wrapping();
                break;
            }
            if m_take > 0 && (p_take > 0 || m_take > 1) {
                m_take = if p_take > 0 {
                    m_take.saturating_sub(1)
                } else {
                    (m_take / 2).max(1)
                };
            } else if p_take > 1 {
                p_take = (p_take / 2).max(1);
            } else {
                return Err(RealtimeWireError::PayloadTooLarge {
                    size: frame.len(),
                    max: max_datagram_bytes,
                });
            }
        }
    }

    Ok(out)
}

/// Column data payload for building a [`df_wire::ColumnarTableFrame`].
#[derive(Debug, Clone, PartialEq)]
pub enum ColumnarColumnValues {
    /// All rows are null (no value buffer emitted).
    Null,
    /// IEEE-754 `f64` values (length equals `row_count`).
    Float64(Vec<f64>),
    /// Signed 64-bit integers (length equals `row_count`).
    Int64(Vec<i64>),
    /// Boolean values (length equals `row_count`).
    Bool(Vec<bool>),
    /// Contiguous UTF-8 bytes plus `row_count + 1` byte offsets.
    Utf8Packed { bytes: Vec<u8>, offsets: Vec<u32> },
    /// Low-cardinality dictionary strings plus `row_count` dictionary indices.
    DictUtf8 {
        dictionary: Vec<String>,
        indices: Vec<u32>,
    },
}

/// Input column definition for [`encode_columnar_table_frame`].
///
/// When `null_bitmap` is `Some`, bit `row_idx & 7` of byte `row_idx >> 3` equals `1` if the cell
/// at `row_idx` is null.
#[derive(Debug, Clone, PartialEq)]
pub struct ColumnarColumnInput {
    pub name: String,
    pub null_bitmap: Option<Vec<u8>>,
    pub values: ColumnarColumnValues,
}

/// Parameters describing a [`df_wire::ColumnarTableFrame`] message.
#[derive(Debug, Clone, PartialEq)]
pub struct ColumnarTableInput<'a> {
    pub source_id: &'a str,
    pub table_id: Option<&'a str>,
    pub table_name: Option<&'a str>,
    pub sequence: u64,
    pub timestamp_ms: u64,
    pub mode: df_wire::TablePatchMode,
    pub primary_key_col: Option<&'a str>,
    pub row_count: u32,
    pub content_hash: u64,
    pub unchanged: bool,
    pub columns: &'a [ColumnarColumnInput],
}

/// Sets the null bit for `row_idx` inside a compact LSB-first null bitmap.
pub fn set_null_bit(bitmap: &mut [u8], row_idx: usize) {
    if let Some(byte) = bitmap.get_mut(row_idx >> 3) {
        *byte |= 1u8 << (row_idx & 7);
    }
}

/// Returns `true` when `row_idx` is marked null in an LSB-first null bitmap.
#[must_use]
pub fn is_null_bit_set(bitmap: &[u8], row_idx: usize) -> bool {
    bitmap
        .get(row_idx >> 3)
        .is_some_and(|byte| (byte & (1u8 << (row_idx & 7))) != 0)
}

/// Encodes a `ColumnarTableFrame` envelope using contiguous FlatBuffers vectors.
#[must_use]
pub fn encode_columnar_table_frame(input: &ColumnarTableInput<'_>) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(256 + input.columns.len() * 64);
    let source_off = fbb.create_string(input.source_id);
    let table_id_off = input.table_id.map(|s| fbb.create_string(s));
    let table_name_off = input.table_name.map(|s| fbb.create_string(s));
    let pk_off = input.primary_key_col.map(|s| fbb.create_string(s));

    let col_offs: Vec<_> = input
        .columns
        .iter()
        .map(|col| {
            let name_off = fbb.create_string(&col.name);
            let null_bitmap = col
                .null_bitmap
                .as_deref()
                .filter(|b| b.iter().any(|&v| v != 0))
                .map(|b| fbb.create_vector(b));
            let mut args = df_wire::ColumnarColumnArgs {
                name: Some(name_off),
                null_bitmap,
                ..Default::default()
            };
            match &col.values {
                ColumnarColumnValues::Null => {
                    args.encoding = df_wire::ColumnEncodingKind::Null;
                }
                ColumnarColumnValues::Float64(vals) => {
                    args.encoding = df_wire::ColumnEncodingKind::Float64;
                    args.f64_values = Some(fbb.create_vector(vals));
                }
                ColumnarColumnValues::Int64(vals) => {
                    args.encoding = df_wire::ColumnEncodingKind::Int64;
                    args.i64_values = Some(fbb.create_vector(vals));
                }
                ColumnarColumnValues::Bool(vals) => {
                    args.encoding = df_wire::ColumnEncodingKind::Bool;
                    args.bool_values = Some(fbb.create_vector(vals));
                }
                ColumnarColumnValues::Utf8Packed { bytes, offsets } => {
                    args.encoding = df_wire::ColumnEncodingKind::Utf8Packed;
                    args.utf8_bytes = Some(fbb.create_vector(bytes));
                    args.utf8_offsets = Some(fbb.create_vector(offsets));
                }
                ColumnarColumnValues::DictUtf8 {
                    dictionary,
                    indices,
                } => {
                    args.encoding = df_wire::ColumnEncodingKind::DictUtf8;
                    let str_offs: Vec<_> =
                        dictionary.iter().map(|s| fbb.create_string(s)).collect();
                    args.dict_strings = Some(fbb.create_vector(&str_offs));
                    args.dict_indices = Some(fbb.create_vector(indices));
                }
            }
            df_wire::ColumnarColumn::create(&mut fbb, &args)
        })
        .collect();
    let cols_vec = (!col_offs.is_empty()).then(|| fbb.create_vector(&col_offs));

    let frame = df_wire::ColumnarTableFrame::create(
        &mut fbb,
        &df_wire::ColumnarTableFrameArgs {
            source_id: Some(source_off),
            table_id: table_id_off,
            table_name: table_name_off,
            sequence: input.sequence,
            timestamp_ms: input.timestamp_ms,
            mode: input.mode,
            primary_key_col: pk_off,
            row_count: input.row_count,
            content_hash: input.content_hash,
            unchanged: input.unchanged,
            columns: cols_vec,
        },
    );
    finish_envelope(
        &mut fbb,
        df_wire::DataFeedKind::ColumnarTableFrame,
        |args| {
            args.columnar_table = Some(frame);
        },
    )
}

/// Owned entry for building a [`df_wire::SymbolDictionaryFrame`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SymbolEntryInput {
    pub hash: u64,
    pub slot_id: Option<String>,
    pub symbol: String,
    pub kind: df_wire::SymbolKind,
}

/// Encodes a `SymbolDictionaryFrame` envelope.
#[must_use]
pub fn encode_symbol_dictionary_frame(generation: u64, entries: &[SymbolEntryInput]) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(64 + entries.len() * 48);
    let entry_offs: Vec<_> = entries
        .iter()
        .map(|entry| {
            let slot_off = entry.slot_id.as_deref().map(|s| fbb.create_string(s));
            let sym_off = fbb.create_string(&entry.symbol);
            df_wire::SymbolEntry::create(
                &mut fbb,
                &df_wire::SymbolEntryArgs {
                    hash: entry.hash,
                    slot_id: slot_off,
                    symbol: Some(sym_off),
                    kind: entry.kind,
                },
            )
        })
        .collect();
    let entries_vec = (!entry_offs.is_empty()).then(|| fbb.create_vector(&entry_offs));
    let frame = df_wire::SymbolDictionaryFrame::create(
        &mut fbb,
        &df_wire::SymbolDictionaryFrameArgs {
            generation,
            entries: entries_vec,
        },
    );
    finish_envelope(
        &mut fbb,
        df_wire::DataFeedKind::SymbolDictionaryFrame,
        |args| {
            args.symbol_dictionary = Some(frame);
        },
    )
}

/// Parameters for encoding a [`df_wire::RealtimeHello`] handshake message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RealtimeHelloInput<'a> {
    pub slug: &'a str,
    pub revision: Option<&'a str>,
    pub board_id: Option<&'a str>,
    pub client_kind: Option<&'a str>,
    pub guest_password: Option<&'a str>,
    pub params: &'a [(String, String)],
    pub last_table_seqs: &'a [(String, u64)],
    pub last_telemetry_seq: u64,
}

/// Encodes a `RealtimeHello` envelope.
#[must_use]
pub fn encode_realtime_hello(input: &RealtimeHelloInput<'_>) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(192);
    let slug = fbb.create_string(input.slug);
    let revision = input.revision.map(|s| fbb.create_string(s));
    let board_id = input.board_id.map(|s| fbb.create_string(s));
    let client_kind = input.client_kind.map(|s| fbb.create_string(s));
    let guest_password = input.guest_password.map(|s| fbb.create_string(s));
    let params = encode_param_pairs(&mut fbb, input.params);
    let seqs = (!input.last_table_seqs.is_empty()).then(|| {
        let offs: Vec<_> = input
            .last_table_seqs
            .iter()
            .map(|(source_id, sequence)| {
                let id_off = fbb.create_string(source_id);
                df_wire::SourceSeqCursor::create(
                    &mut fbb,
                    &df_wire::SourceSeqCursorArgs {
                        source_id: Some(id_off),
                        sequence: *sequence,
                    },
                )
            })
            .collect();
        fbb.create_vector(&offs)
    });
    let msg = df_wire::RealtimeHello::create(
        &mut fbb,
        &df_wire::RealtimeHelloArgs {
            slug: Some(slug),
            revision,
            board_id,
            client_kind,
            guest_password,
            params,
            last_table_seqs: seqs,
            last_telemetry_seq: input.last_telemetry_seq,
        },
    );
    finish_envelope(&mut fbb, df_wire::DataFeedKind::RealtimeHello, |args| {
        args.realtime_hello = Some(msg);
    })
}

/// Encodes a `RealtimeWelcome` envelope.
#[must_use]
pub fn encode_realtime_welcome(
    session_id: &str,
    server_revision: Option<&str>,
    sync_mode: u8,
    server_time_ms: u64,
    accepted_transport: Option<&str>,
    dict_generation: u64,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(128);
    let sid = fbb.create_string(session_id);
    let rev = server_revision.map(|s| fbb.create_string(s));
    let transport = accepted_transport.map(|s| fbb.create_string(s));
    let msg = df_wire::RealtimeWelcome::create(
        &mut fbb,
        &df_wire::RealtimeWelcomeArgs {
            session_id: Some(sid),
            server_revision: rev,
            sync_mode,
            server_time_ms,
            accepted_transport: transport,
            dict_generation,
        },
    );
    finish_envelope(&mut fbb, df_wire::DataFeedKind::RealtimeWelcome, |args| {
        args.realtime_welcome = Some(msg);
    })
}

/// Encodes a `RealtimeSubscribe` envelope.
#[must_use]
pub fn encode_realtime_subscribe(
    board_id: Option<&str>,
    source_ids: &[String],
    params: &[(String, String)],
    remote_room_id: Option<&str>,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(128);
    let board_off = board_id.map(|s| fbb.create_string(s));
    let sources_vec = (!source_ids.is_empty()).then(|| {
        let offs: Vec<_> = source_ids.iter().map(|s| fbb.create_string(s)).collect();
        fbb.create_vector(&offs)
    });
    let params_vec = encode_param_pairs(&mut fbb, params);
    let room_off = remote_room_id.map(|s| fbb.create_string(s));
    let msg = df_wire::RealtimeSubscribe::create(
        &mut fbb,
        &df_wire::RealtimeSubscribeArgs {
            board_id: board_off,
            source_ids: sources_vec,
            params: params_vec,
            remote_room_id: room_off,
        },
    );
    finish_envelope(&mut fbb, df_wire::DataFeedKind::RealtimeSubscribe, |args| {
        args.realtime_subscribe = Some(msg);
    })
}

/// Encodes a `RealtimeUnsubscribe` envelope.
#[must_use]
pub fn encode_realtime_unsubscribe(source_ids: &[String], remote_room_id: Option<&str>) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(96);
    let sources_vec = (!source_ids.is_empty()).then(|| {
        let offs: Vec<_> = source_ids.iter().map(|s| fbb.create_string(s)).collect();
        fbb.create_vector(&offs)
    });
    let room_off = remote_room_id.map(|s| fbb.create_string(s));
    let msg = df_wire::RealtimeUnsubscribe::create(
        &mut fbb,
        &df_wire::RealtimeUnsubscribeArgs {
            source_ids: sources_vec,
            remote_room_id: room_off,
        },
    );
    finish_envelope(
        &mut fbb,
        df_wire::DataFeedKind::RealtimeUnsubscribe,
        |args| {
            args.realtime_unsubscribe = Some(msg);
        },
    )
}

/// Encodes a `RealtimeHeartbeat` ping or pong envelope.
#[must_use]
pub fn encode_realtime_heartbeat(
    nonce: u64,
    client_time_ms: u64,
    server_time_ms: u64,
    is_pong: bool,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(64);
    let msg = df_wire::RealtimeHeartbeat::create(
        &mut fbb,
        &df_wire::RealtimeHeartbeatArgs {
            nonce,
            client_time_ms,
            server_time_ms,
            is_pong,
        },
    );
    finish_envelope(&mut fbb, df_wire::DataFeedKind::RealtimeHeartbeat, |args| {
        args.realtime_heartbeat = Some(msg);
    })
}

/// Encodes a `PublicationSyncNotice` envelope announcing a new published revision.
#[must_use]
pub fn encode_publication_sync_notice(
    slug: &str,
    new_revision: &str,
    etag: Option<&str>,
    sync_mode: u8,
    published_at_ms: u64,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(128);
    let slug_off = fbb.create_string(slug);
    let rev_off = fbb.create_string(new_revision);
    let etag_off = etag.map(|s| fbb.create_string(s));
    let msg = df_wire::PublicationSyncNotice::create(
        &mut fbb,
        &df_wire::PublicationSyncNoticeArgs {
            slug: Some(slug_off),
            new_revision: Some(rev_off),
            etag: etag_off,
            sync_mode,
            published_at_ms,
        },
    );
    finish_envelope(
        &mut fbb,
        df_wire::DataFeedKind::PublicationSyncNotice,
        |args| {
            args.publication_sync = Some(msg);
        },
    )
}

/// Encodes a `ControlActionRequest` envelope.
#[must_use]
pub fn encode_control_action_request(
    request_id: &str,
    action: &str,
    source_id: Option<&str>,
    target_id: Option<&str>,
    payload_json: Option<&str>,
) -> Vec<u8> {
    let cap = 128 + payload_json.map_or(0, str::len);
    let mut fbb = FlatBufferBuilder::with_capacity(cap);
    let req_off = fbb.create_string(request_id);
    let act_off = fbb.create_string(action);
    let src_off = source_id.map(|s| fbb.create_string(s));
    let tgt_off = target_id.map(|s| fbb.create_string(s));
    let payload_off = payload_json.map(|s| fbb.create_string(s));
    let msg = df_wire::ControlActionRequest::create(
        &mut fbb,
        &df_wire::ControlActionRequestArgs {
            request_id: Some(req_off),
            action: Some(act_off),
            source_id: src_off,
            target_id: tgt_off,
            payload_json: payload_off,
        },
    );
    finish_envelope(
        &mut fbb,
        df_wire::DataFeedKind::ControlActionRequest,
        |args| {
            args.control_action_request = Some(msg);
        },
    )
}

/// Encodes a `ControlActionAck` envelope.
#[must_use]
pub fn encode_control_action_ack(
    request_id: &str,
    ok: bool,
    message: Option<&str>,
    payload_json: Option<&str>,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(128);
    let req_off = fbb.create_string(request_id);
    let msg_off = message.map(|s| fbb.create_string(s));
    let payload_off = payload_json.map(|s| fbb.create_string(s));
    let msg = df_wire::ControlActionAck::create(
        &mut fbb,
        &df_wire::ControlActionAckArgs {
            request_id: Some(req_off),
            ok,
            message: msg_off,
            payload_json: payload_off,
        },
    );
    finish_envelope(&mut fbb, df_wire::DataFeedKind::ControlActionAck, |args| {
        args.control_action_ack = Some(msg);
    })
}

/// Encodes a `RemoteRoomFrame` envelope for cross-device remote control.
#[must_use]
pub fn encode_remote_room_frame(
    room_id: &str,
    role: &str,
    timestamp_ms: u64,
    payload_json: &str,
) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(96 + payload_json.len());
    let room_off = fbb.create_string(room_id);
    let role_off = fbb.create_string(role);
    let payload_off = fbb.create_string(payload_json);
    let msg = df_wire::RemoteRoomFrame::create(
        &mut fbb,
        &df_wire::RemoteRoomFrameArgs {
            room_id: Some(room_off),
            role: Some(role_off),
            timestamp_ms,
            payload_json: Some(payload_off),
        },
    );
    finish_envelope(&mut fbb, df_wire::DataFeedKind::RemoteRoomFrame, |args| {
        args.remote_room = Some(msg);
    })
}

/// Encodes a DTDF `Error` envelope.
#[must_use]
pub fn encode_realtime_error(message: &str) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::with_capacity(64 + message.len());
    let msg_off = fbb.create_string(message);
    finish_envelope(&mut fbb, df_wire::DataFeedKind::Error, |args| {
        args.error_message = Some(msg_off);
    })
}

fn encode_param_pairs<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    params: &[(String, String)],
) -> Option<
    flatbuffers::WIPOffset<
        flatbuffers::Vector<'a, flatbuffers::ForwardsUOffset<df_wire::RealtimeParamPair<'a>>>,
    >,
> {
    (!params.is_empty()).then(|| {
        let offs: Vec<_> = params
            .iter()
            .map(|(k, v)| {
                let k_off = fbb.create_string(k);
                let v_off = fbb.create_string(v);
                df_wire::RealtimeParamPair::create(
                    fbb,
                    &df_wire::RealtimeParamPairArgs {
                        key: Some(k_off),
                        value: Some(v_off),
                    },
                )
            })
            .collect();
        fbb.create_vector(&offs)
    })
}

fn finish_envelope<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    kind: df_wire::DataFeedKind,
    fill: impl FnOnce(&mut df_wire::DataFeedEnvelopeArgs<'a>),
) -> Vec<u8> {
    let mut args = df_wire::DataFeedEnvelopeArgs {
        kind,
        ..Default::default()
    };
    fill(&mut args);
    let env = df_wire::DataFeedEnvelope::create(fbb, &args);
    df_wire::finish_data_feed_envelope_buffer(fbb, env);
    fbb.finished_data().to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newtypes_aligned_bytes_and_mtu_splitter_work() {
        let nh = NodeHash::from_slot_node("s1", "pump_1");
        let mh = MetricHash::from_name("temperature");
        assert_eq!(nh.as_u64(), intern_node_hash64("s1", "pump_1"));
        assert_eq!(mh.as_u64(), intern_hash64("temperature"));
        assert_eq!(format!("{nh:x}"), format!("{:x}", nh.as_u64()));
        let seq = StreamSeq::from(0x1_0005).next();
        assert_eq!(seq.as_u64(), 0x1_0006);
        assert_eq!(seq.low16(), FrameSeq16(6));
        assert!(FrameSeq16(0).is_newer_than(FrameSeq16(u16::MAX)));

        // Unaligned input slice -> AlignedBytes guarantees 8-byte alignment.
        let dtdf = encode_twin_telemetry_frame(
            "sim",
            1,
            100,
            1,
            &[TwinPoseInput {
                node_hash: nh.as_u64(),
                patch_mask: 1,
                state_hash_low32: 7,
                position: [1.0, 2.0, 3.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                opacity: 1.0,
            }],
            &[],
        );
        let framed = encode_dtrt_frame(
            DtrtLane::Telemetry3d,
            1,
            DTRT_FLAG_DROP_ELIGIBLE,
            &dtdf,
            false,
        )
        .expect("frame");
        let mut padded = vec![0xaa_u8];
        padded.extend_from_slice(&framed);
        let (_hdr, aligned) = decode_dtrt_frame_aligned(&padded[1..]).expect("aligned decode");
        assert_eq!(aligned.as_ptr().align_offset(8), 0);
        assert_eq!(aligned.as_slice(), dtdf.as_slice());

        // MTU splitter splits 40 poses + 20 metrics into packets <= 1200 bytes.
        let poses: Vec<_> = (0..40_u64)
            .map(|i| TwinPoseInput {
                node_hash: i + 1,
                patch_mask: 1,
                state_hash_low32: 0,
                position: [i as f32, 0.0, 0.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                opacity: 1.0,
            })
            .collect();
        let metrics: Vec<_> = (0..20_u64)
            .map(|i| TwinMetricInput {
                node_hash: i + 1,
                metric_hash: mh.as_u64(),
                timestamp_ms: 1000 + i,
                value: i as f64,
            })
            .collect();
        let chunks = split_twin_telemetry_for_mtu(
            "plc_line_1",
            StreamSeq(99),
            1000,
            1,
            &poses,
            &metrics,
            1200,
            FrameSeq16(10),
        )
        .expect("split mtu");
        assert!(chunks.len() > 1, "expected multiple datagram chunks");
        let mut total_poses = 0usize;
        let mut total_metrics = 0usize;
        for (idx, chunk) in chunks.iter().enumerate() {
            assert!(
                chunk.len() <= 1200,
                "chunk {idx} exceeded MTU: {}",
                chunk.len()
            );
            let (hdr, body) = decode_dtrt_frame(chunk).expect("chunk frame");
            assert_eq!(hdr.lane, DtrtLane::Telemetry3d);
            assert!(hdr.is_drop_eligible());
            assert_eq!(
                hdr.seq_low16,
                10_u16.wrapping_add(u16::try_from(idx).expect("idx"))
            );
            let env = verify_dtdf_envelope(&body).expect("chunk dtdf");
            let tel = env.twin_telemetry().expect("tel");
            total_poses += tel.poses().map_or(0, |v| v.len());
            total_metrics += tel.metrics().map_or(0, |v| v.len());
        }
        assert_eq!(total_poses, 40);
        assert_eq!(total_metrics, 20);

        // MTU too small for a single sample returns PayloadTooLarge.
        assert!(matches!(
            split_twin_telemetry_for_mtu(
                "plc_line_1",
                StreamSeq(100),
                1000,
                1,
                &poses[..1],
                &[],
                64,
                FrameSeq16(0),
            ),
            Err(RealtimeWireError::PayloadTooLarge { .. })
        ));
    }

    #[test]
    fn twin_struct_sizes_match_schema_contract() {
        assert_eq!(size_of::<df_wire::TwinPoseSample>(), TWIN_POSE_SAMPLE_BYTES);
        assert_eq!(
            size_of::<df_wire::TwinMetricSample>(),
            TWIN_METRIC_SAMPLE_BYTES
        );
    }

    #[test]
    fn dtrt_header_roundtrip_and_validation() {
        let header = DtrtHeader {
            flags: DTRT_FLAG_DELTA | DTRT_FLAG_DROP_ELIGIBLE,
            lane: DtrtLane::Telemetry3d,
            seq_low16: 0x1234,
            payload_len: 512,
        };
        let raw = header.encode();
        assert_eq!(raw.len(), DTRT_HEADER_LEN);
        assert_eq!(
            raw[0],
            DTRT_VERSION | DTRT_FLAG_DELTA | DTRT_FLAG_DROP_ELIGIBLE
        );
        assert_eq!(raw[1], 2);
        let decoded = DtrtHeader::decode(&raw).expect("valid header");
        assert_eq!(decoded, header);
        assert!(!decoded.is_lz4());
        assert!(decoded.is_delta());
        assert!(decoded.is_drop_eligible());

        assert!(matches!(
            DtrtHeader::decode(&[0u8; 7]),
            Err(RealtimeWireError::TruncatedHeader { actual: 7 })
        ));
        let mut bad_ver = raw;
        bad_ver[0] = 1;
        assert!(matches!(
            DtrtHeader::decode(&bad_ver),
            Err(RealtimeWireError::UnsupportedVersion(1))
        ));
        let mut bad_flag = raw;
        bad_flag[0] = DTRT_VERSION | 0x80;
        assert!(matches!(
            DtrtHeader::decode(&bad_flag),
            Err(RealtimeWireError::UnknownFlags(0x80))
        ));
        let mut bad_lane = raw;
        bad_lane[1] = 9;
        assert!(matches!(
            DtrtHeader::decode(&bad_lane),
            Err(RealtimeWireError::UnknownLane(9))
        ));
        let mut too_large = raw;
        too_large[4..8].copy_from_slice(&((MAX_RAW_FRAME_BYTES as u32) + 1).to_le_bytes());
        assert!(matches!(
            DtrtHeader::decode(&too_large),
            Err(RealtimeWireError::PayloadTooLarge { .. })
        ));
    }

    #[test]
    fn sequence_wraparound_comparison_works() {
        assert!(is_seq_newer_u16(1, 0));
        assert!(is_seq_newer_u16(0, u16::MAX));
        assert!(is_seq_newer_u16(10, u16::MAX - 5));
        assert!(!is_seq_newer_u16(0, 0));
        assert!(!is_seq_newer_u16(u16::MAX, 0));
        assert!(!is_seq_newer_u16(0x8000, 0));
    }

    #[test]
    fn fnv1a_hashes_are_deterministic_and_utf8_safe() {
        assert_eq!(intern_hash64(""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(intern_hash64("hello"), 0xa430_d846_80aa_bd0b);
        assert_eq!(intern_node_hash64("", "pump_01"), intern_hash64("pump_01"));
        assert_eq!(
            intern_node_hash64("slotA", "pump_01"),
            intern_hash64("slotA::pump_01")
        );
        assert_eq!(intern_hash64("温度传感器"), intern_hash64("温度传感器"));
    }

    #[test]
    fn dtrt_frame_preserves_alignment_and_adaptive_lz4() {
        let small = encode_twin_telemetry_frame(
            "sim",
            7,
            1_700_000_000_000,
            1,
            &[TwinPoseInput {
                node_hash: intern_node_hash64("s1", "arm"),
                patch_mask: 0x07,
                state_hash_low32: 0xdead_beef,
                position: [1.0, 2.5, -3.25],
                rotation_deg: [10.0, 20.0, 30.0],
                scale: [1.0, 1.0, 1.0],
                opacity: 0.75,
            }],
            &[TwinMetricInput {
                node_hash: intern_node_hash64("s1", "arm"),
                metric_hash: intern_hash64("temp"),
                timestamp_ms: 1_700_000_000_000,
                value: 42.125,
            }],
        );
        let framed = encode_dtrt_frame(
            DtrtLane::Telemetry3d,
            7,
            DTRT_FLAG_DROP_ELIGIBLE | DTRT_FLAG_LZ4,
            &small,
            true,
        )
        .expect("encode telemetry");
        let (hdr, body) = decode_dtrt_frame(&framed).expect("decode telemetry");
        assert!(!hdr.is_lz4(), "telemetry frames must never use LZ4");
        assert!(hdr.is_drop_eligible());
        assert!(
            matches!(body, Cow::Borrowed(_)),
            "uncompressed frame must be zero-copy"
        );
        assert_eq!(body.as_ptr().align_offset(align_of::<f64>()), 0);
        let env = verify_dtdf_envelope(&body).expect("verify telemetry");
        assert_eq!(env.kind(), df_wire::DataFeedKind::TwinTelemetryFrame);
        let tel = env.twin_telemetry().expect("telemetry payload");
        assert_eq!(tel.poses().expect("poses").len(), 1);
        let pose = tel.poses().expect("poses").get(0);
        assert_eq!(pose.node_hash(), intern_node_hash64("s1", "arm"));
        assert!((pose.pos_y() - 2.5).abs() < f32::EPSILON);
        assert!((pose.opacity() - 0.75).abs() < f32::EPSILON);
        let metric = tel.metrics().expect("metrics").get(0);
        assert!((metric.value() - 42.125).abs() < f64::EPSILON);

        // Compressible large columnar payload must set FLAG_LZ4 and roundtrip identically.
        let count = 512usize;
        let large_cols = vec![ColumnarColumnInput {
            name: "value".to_owned(),
            null_bitmap: None,
            values: ColumnarColumnValues::Float64(vec![12.5; count]),
        }];
        let large_dtdf = encode_columnar_table_frame(&ColumnarTableInput {
            source_id: "src_1",
            table_id: Some("tbl_1"),
            table_name: Some("metrics"),
            sequence: 9,
            timestamp_ms: 1_700_000_000_123,
            mode: df_wire::TablePatchMode::Snapshot,
            primary_key_col: None,
            row_count: u32::try_from(count).expect("row count"),
            content_hash: 99,
            unchanged: false,
            columns: &large_cols,
        });
        assert!(large_dtdf.len() >= LZ4_MIN_BYTES);
        let lz4_framed =
            encode_dtrt_frame(DtrtLane::TableData, 9, 0, &large_dtdf, true).expect("encode lz4");
        assert!(lz4_framed.len() < large_dtdf.len());
        let (lhdr, lbody) = decode_dtrt_frame(&lz4_framed).expect("decode lz4");
        assert!(lhdr.is_lz4());
        assert_eq!(lbody.as_ref(), large_dtdf.as_slice());

        // Stream prefix handles partial header, partial body, and back-to-back frames.
        assert!(
            decode_dtrt_stream_prefix(&lz4_framed[..4])
                .expect("partial hdr")
                .is_none()
        );
        assert!(
            decode_dtrt_stream_prefix(&lz4_framed[..12])
                .expect("partial body")
                .is_none()
        );
        let mut stream = Vec::new();
        stream.extend_from_slice(&framed);
        stream.extend_from_slice(&lz4_framed);
        let f1 = decode_dtrt_stream_prefix(&stream)
            .expect("frame 1")
            .expect("some");
        assert_eq!(f1.header.lane, DtrtLane::Telemetry3d);
        let f2 = decode_dtrt_stream_prefix(&stream[f1.consumed..])
            .expect("frame 2")
            .expect("some");
        assert_eq!(f2.header.lane, DtrtLane::TableData);
        assert_eq!(f2.payload.as_ref(), large_dtdf.as_slice());
        assert_eq!(f1.consumed + f2.consumed, stream.len());

        // Decompression bomb header > MAX_RAW_FRAME_BYTES must be rejected.
        let mut bomb = Vec::with_capacity(16);
        let bomb_hdr = DtrtHeader {
            flags: DTRT_FLAG_LZ4,
            lane: DtrtLane::TableData,
            seq_low16: 1,
            payload_len: 8,
        };
        bomb.extend_from_slice(&bomb_hdr.encode());
        bomb.extend_from_slice(&((MAX_RAW_FRAME_BYTES as u32) + 1).to_le_bytes());
        bomb.extend_from_slice(&[0u8; 4]);
        assert!(matches!(
            decode_dtrt_frame(&bomb),
            Err(RealtimeWireError::PayloadTooLarge { .. })
        ));
        // Short LZ4 payload (< 4 bytes) must return InvalidLz4Header.
        let mut short_lz4 = Vec::with_capacity(10);
        short_lz4.extend_from_slice(
            &DtrtHeader {
                flags: DTRT_FLAG_LZ4,
                lane: DtrtLane::TableData,
                seq_low16: 2,
                payload_len: 2,
            }
            .encode(),
        );
        short_lz4.extend_from_slice(&[1, 2]);
        assert!(matches!(
            decode_dtrt_frame(&short_lz4),
            Err(RealtimeWireError::InvalidLz4Header)
        ));
        // Tiny LZ4 frame declaring 16 MiB must fail expansion-ratio check before allocating 16 MiB.
        let mut ratio_bomb = Vec::with_capacity(16);
        ratio_bomb.extend_from_slice(
            &DtrtHeader {
                flags: DTRT_FLAG_LZ4,
                lane: DtrtLane::TableData,
                seq_low16: 3,
                payload_len: 8,
            }
            .encode(),
        );
        ratio_bomb.extend_from_slice(&(MAX_RAW_FRAME_BYTES as u32).to_le_bytes());
        ratio_bomb.extend_from_slice(&[0u8; 4]);
        assert!(matches!(
            decode_dtrt_frame(&ratio_bomb),
            Err(RealtimeWireError::InvalidLz4Header)
        ));
    }

    #[test]
    fn incompressible_payload_skips_lz4() {
        let mut noise = vec![0u8; 2048];
        let mut x: u64 = 0x9e37_79b9_7f4a_7c15;
        for byte in &mut noise {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            *byte = (x & 0xff) as u8;
        }
        let framed =
            encode_dtrt_frame(DtrtLane::TableData, 1, 0, &noise, true).expect("encode noise");
        let (hdr, body) = decode_dtrt_frame(&framed).expect("decode noise");
        assert!(!hdr.is_lz4());
        assert_eq!(body.as_ref(), noise.as_slice());
    }

    #[test]
    fn columnar_table_encodes_all_six_column_types_and_null_bitmap() {
        let mut null_map = vec![0u8; 1];
        set_null_bit(&mut null_map, 1);
        let cols = vec![
            ColumnarColumnInput {
                name: "empty".to_owned(),
                null_bitmap: None,
                values: ColumnarColumnValues::Null,
            },
            ColumnarColumnInput {
                name: "temp".to_owned(),
                null_bitmap: Some(null_map),
                values: ColumnarColumnValues::Float64(vec![23.5, 0.0, 26.25]),
            },
            ColumnarColumnInput {
                name: "count".to_owned(),
                null_bitmap: None,
                values: ColumnarColumnValues::Int64(vec![10, 20, -3]),
            },
            ColumnarColumnInput {
                name: "ok".to_owned(),
                null_bitmap: None,
                values: ColumnarColumnValues::Bool(vec![true, false, true]),
            },
            ColumnarColumnInput {
                name: "label".to_owned(),
                null_bitmap: None,
                values: ColumnarColumnValues::Utf8Packed {
                    bytes: b"ab\xe4\xb8\xad".to_vec(),
                    offsets: vec![0, 1, 2, 5],
                },
            },
            ColumnarColumnInput {
                name: "status".to_owned(),
                null_bitmap: None,
                values: ColumnarColumnValues::DictUtf8 {
                    dictionary: vec!["ON".to_owned(), "OFF".to_owned()],
                    indices: vec![0, 1, 0],
                },
            },
        ];
        let raw = encode_columnar_table_frame(&ColumnarTableInput {
            source_id: "db_1",
            table_id: Some("t1"),
            table_name: Some("sensors"),
            sequence: 42,
            timestamp_ms: 1_700_000_001_000,
            mode: df_wire::TablePatchMode::UpsertByKey,
            primary_key_col: Some("label"),
            row_count: 3,
            content_hash: 0xabc,
            unchanged: false,
            columns: &cols,
        });
        let env = verify_dtdf_envelope(&raw).expect("verify columnar");
        let tbl = env.columnar_table().expect("columnar payload");
        assert_eq!(tbl.row_count(), 3);
        assert_eq!(tbl.mode(), df_wire::TablePatchMode::UpsertByKey);
        assert_eq!(tbl.primary_key_col(), Some("label"));
        let wire_cols = tbl.columns().expect("columns");
        assert_eq!(wire_cols.len(), 6);
        assert_eq!(
            wire_cols.get(0).encoding(),
            df_wire::ColumnEncodingKind::Null
        );
        let temp_nulls = wire_cols.get(1).null_bitmap().expect("null bitmap");
        assert!(!is_null_bit_set(temp_nulls.bytes(), 0));
        assert!(is_null_bit_set(temp_nulls.bytes(), 1));
        assert_eq!(wire_cols.get(2).i64_values().expect("i64").get(2), -3);
        assert!(wire_cols.get(3).bool_values().expect("bool").get(0));
        assert_eq!(wire_cols.get(4).utf8_offsets().expect("offsets").get(3), 5);
        assert_eq!(wire_cols.get(5).dict_strings().expect("dict").get(1), "OFF");
    }

    #[test]
    fn control_envelopes_roundtrip() {
        let hello = encode_realtime_hello(&RealtimeHelloInput {
            slug: "factory",
            revision: Some("rev-1"),
            board_id: Some("b-home"),
            client_kind: Some("web"),
            guest_password: None,
            params: &[("line".to_owned(), "A1".to_owned())],
            last_table_seqs: &[("src1".to_owned(), 11)],
            last_telemetry_seq: 55,
        });
        let h_env = verify_dtdf_envelope(&hello).expect("hello");
        assert_eq!(h_env.kind(), df_wire::DataFeedKind::RealtimeHello);
        assert_eq!(h_env.realtime_hello().expect("h").last_telemetry_seq(), 55);

        let welcome = encode_realtime_welcome("sess-1", Some("rev-1"), 1, 1000, Some("wt"), 2);
        let w_env = verify_dtdf_envelope(&welcome).expect("welcome");
        assert_eq!(w_env.realtime_welcome().expect("w").sync_mode(), 1);

        let notice = encode_publication_sync_notice("factory", "rev-2", Some("\"h\""), 1, 2000);
        let n_env = verify_dtdf_envelope(&notice).expect("notice");
        assert_eq!(n_env.publication_sync().expect("n").new_revision(), "rev-2");

        let room = encode_remote_room_frame("room-9", "controller", 3000, r#"{"cmd":"next"}"#);
        let r_env = verify_dtdf_envelope(&room).expect("room");
        assert_eq!(r_env.remote_room().expect("r").room_id(), "room-9");
    }

    #[test]
    fn emits_cross_language_lz4_columnar_golden_frame() {
        let count = 200usize;
        let mut null_map = vec![0u8; count.div_ceil(8)];
        set_null_bit(&mut null_map, 3);
        let labels = (0..count)
            .map(|i| format!("sensor_node_{i:03}_温度"))
            .collect::<Vec<_>>();
        let mut utf8_bytes = Vec::new();
        let mut utf8_offsets = Vec::with_capacity(count + 1);
        utf8_offsets.push(0);
        for s in &labels {
            utf8_bytes.extend_from_slice(s.as_bytes());
            utf8_offsets.push(u32::try_from(utf8_bytes.len()).expect("len"));
        }
        let cols = vec![
            ColumnarColumnInput {
                name: "temp".to_owned(),
                null_bitmap: Some(null_map),
                values: ColumnarColumnValues::Float64(vec![42.25; count]),
            },
            ColumnarColumnInput {
                name: "label".to_owned(),
                null_bitmap: None,
                values: ColumnarColumnValues::Utf8Packed {
                    bytes: utf8_bytes,
                    offsets: utf8_offsets,
                },
            },
            ColumnarColumnInput {
                name: "state".to_owned(),
                null_bitmap: None,
                values: ColumnarColumnValues::DictUtf8 {
                    dictionary: vec!["OK".to_owned(), "WARN".to_owned()],
                    indices: (0..count)
                        .map(|i| u32::try_from(i % 2).expect("idx"))
                        .collect(),
                },
            },
        ];
        let raw = encode_columnar_table_frame(&ColumnarTableInput {
            source_id: "golden_lz4",
            table_id: Some("t_gold"),
            table_name: Some("metrics"),
            sequence: 77,
            timestamp_ms: 1_700_000_000_777,
            mode: df_wire::TablePatchMode::Snapshot,
            primary_key_col: None,
            row_count: u32::try_from(count).expect("row count"),
            content_hash: 0x1234,
            unchanged: false,
            columns: &cols,
        });
        let framed =
            encode_dtrt_frame(DtrtLane::TableData, 77, 0, &raw, true).expect("encode golden lz4");
        let (hdr, body) = decode_dtrt_frame(&framed).expect("decode golden lz4");
        assert!(
            hdr.is_lz4(),
            "golden fixture must actually use LZ4 compression"
        );
        assert_eq!(body.as_ref(), raw.as_slice());
        if std::env::var("PRINT_GOLDEN_LZ4").is_ok() {
            let hex: String = framed.iter().map(|b| format!("{b:02x}")).collect();
            println!("GOLDEN_LZ4_HEX={hex}");
        }
    }
}
