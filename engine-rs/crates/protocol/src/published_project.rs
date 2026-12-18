//! Shared `DTPJ` FlatBuffers deployment package decoder/encoder used by the native desktop player
//! (`digitaltwin-player`) and backend tooling.

use std::{error::Error, fmt};

use flatbuffers::FlatBufferBuilder;

use crate::{
    DecodedCanvasDocument, ProtocolError, decode_canvas_document,
    published_project_generated as wire,
};

/// Texture key/URL entry referenced by a [`PublishedBoardEntry`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishedTextureEntry {
    pub key: String,
    pub url: String,
}

/// Asset reference stored in a `DTPJ` deployment package.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishedAssetEntry {
    pub key: String,
    pub url: String,
    pub mime_type: Option<String>,
    pub byte_len: u64,
    pub sha256: Option<String>,
}

/// Single board inside a `DTPJ` deployment package carrying a raw `DTCD` `CanvasDocumentSnapshot`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishedBoardEntry {
    pub id: String,
    pub name: String,
    pub canvas_snapshot: Vec<u8>,
    pub textures: Vec<PublishedTextureEntry>,
}

/// Decoded `DTPJ` published project deployment package.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishedProjectPackage {
    pub name: String,
    pub project_id: Option<String>,
    pub published_slug: Option<String>,
    pub published_revision: Option<String>,
    pub draft_revision: Option<String>,
    pub exported_at_ms: u64,
    pub boards: Vec<PublishedBoardEntry>,
    pub assets: Vec<PublishedAssetEntry>,
}

/// Error returned when verifying or decoding a `DTPJ` deployment package.
#[derive(Debug)]
#[non_exhaustive]
pub enum PublishedProjectError {
    /// Buffer lacks the `DTPJ` FlatBuffers file identifier.
    WrongIdentifier,
    /// FlatBuffers structural verification failed.
    InvalidBuffer(flatbuffers::InvalidFlatbuffer),
    /// Package contains no boards.
    EmptyBoards,
    /// Requested board ID was not found in the package.
    BoardNotFound(String),
    /// Decoding the selected board's `DTCD` canvas snapshot failed.
    CanvasDecode(ProtocolError),
}

impl fmt::Display for PublishedProjectError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WrongIdentifier => f.write_str("expected a DTPJ published project package"),
            Self::InvalidBuffer(err) => {
                write!(f, "invalid FlatBuffers DTPJ package: {err}")
            }
            Self::EmptyBoards => f.write_str("DTPJ published project package contains no boards"),
            Self::BoardNotFound(id) => {
                write!(f, "requested board '{id}' not found in DTPJ package")
            }
            Self::CanvasDecode(err) => write!(f, "failed to decode board DTCD snapshot: {err}"),
        }
    }
}

impl Error for PublishedProjectError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::InvalidBuffer(err) => Some(err),
            Self::CanvasDecode(err) => Some(err),
            _ => None,
        }
    }
}

impl From<ProtocolError> for PublishedProjectError {
    fn from(value: ProtocolError) -> Self {
        Self::CanvasDecode(value)
    }
}

impl PublishedProjectPackage {
    /// Resolves the board index matching `board_id` (by exact ID or board name), defaulting to
    /// index `0` (home board) when `board_id` is `None` or empty.
    ///
    /// # Errors
    /// Returns [`PublishedProjectError::EmptyBoards`] or [`PublishedProjectError::BoardNotFound`].
    pub fn resolve_board_index(
        &self,
        board_id: Option<&str>,
    ) -> Result<usize, PublishedProjectError> {
        if self.boards.is_empty() {
            return Err(PublishedProjectError::EmptyBoards);
        }
        let Some(target) = board_id.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(0);
        };
        self.boards
            .iter()
            .position(|b| b.id == target || b.name == target)
            .ok_or_else(|| PublishedProjectError::BoardNotFound(target.to_owned()))
    }

    /// Decodes the `DTCD` [`DecodedCanvasDocument`] for board at `index`.
    ///
    /// # Errors
    /// Returns [`PublishedProjectError::BoardNotFound`] or [`PublishedProjectError::CanvasDecode`].
    pub fn decode_board_at(
        &self,
        index: usize,
    ) -> Result<DecodedCanvasDocument, PublishedProjectError> {
        let board = self
            .boards
            .get(index)
            .ok_or_else(|| PublishedProjectError::BoardNotFound(index.to_string()))?;
        decode_canvas_document(&board.canvas_snapshot).map_err(PublishedProjectError::CanvasDecode)
    }
}

/// Verifies and decodes a `DTPJ` FlatBuffers deployment package.
///
/// # Errors
/// Returns [`PublishedProjectError`] if the identifier, FlatBuffer layout, or board list is
/// invalid.
pub fn decode_published_project(
    bytes: &[u8],
) -> Result<PublishedProjectPackage, PublishedProjectError> {
    const HEADER_LEN: usize = flatbuffers::SIZE_UOFFSET + flatbuffers::FILE_IDENTIFIER_LENGTH;
    if bytes.len() < HEADER_LEN || !wire::published_project_buffer_has_identifier(bytes) {
        return Err(PublishedProjectError::WrongIdentifier);
    }
    let project =
        wire::root_as_published_project(bytes).map_err(PublishedProjectError::InvalidBuffer)?;
    let raw_boards = project.boards();
    if raw_boards.is_empty() {
        return Err(PublishedProjectError::EmptyBoards);
    }

    let mut boards = Vec::with_capacity(raw_boards.len());
    for board in raw_boards.iter() {
        let textures = board
            .textures()
            .map(|list| {
                list.iter()
                    .map(|tex| PublishedTextureEntry {
                        key: tex.key().to_owned(),
                        url: tex.url().to_owned(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        boards.push(PublishedBoardEntry {
            id: board.id().to_owned(),
            name: board.name().to_owned(),
            canvas_snapshot: board.canvas_snapshot().bytes().to_vec(),
            textures,
        });
    }

    let assets = project
        .assets()
        .map(|list| {
            list.iter()
                .map(|asset| PublishedAssetEntry {
                    key: asset.key().to_owned(),
                    url: asset.url().to_owned(),
                    mime_type: asset.mime_type().map(str::to_owned),
                    byte_len: asset.byte_len(),
                    sha256: asset.sha256().map(str::to_owned),
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(PublishedProjectPackage {
        name: project.name().to_owned(),
        project_id: project.project_id().map(str::to_owned),
        published_slug: project.published_slug().map(str::to_owned),
        published_revision: project.published_revision().map(str::to_owned),
        draft_revision: project.draft_revision().map(str::to_owned),
        exported_at_ms: project.exported_at_ms(),
        boards,
        assets,
    })
}

/// Encodes a [`PublishedProjectPackage`] into a valid `DTPJ` FlatBuffers deployment package.
#[must_use]
pub fn encode_published_project(pkg: &PublishedProjectPackage) -> Vec<u8> {
    let mut builder = FlatBufferBuilder::new();
    let name = builder.create_string(&pkg.name);
    let project_id = pkg.project_id.as_deref().map(|s| builder.create_string(s));
    let published_slug = pkg
        .published_slug
        .as_deref()
        .map(|s| builder.create_string(s));
    let published_revision = pkg
        .published_revision
        .as_deref()
        .map(|s| builder.create_string(s));
    let draft_revision = pkg
        .draft_revision
        .as_deref()
        .map(|s| builder.create_string(s));

    let mut board_offsets = Vec::with_capacity(pkg.boards.len());
    for b in &pkg.boards {
        let bid = builder.create_string(&b.id);
        let bname = builder.create_string(&b.name);
        let snap = builder.create_vector(&b.canvas_snapshot);
        let textures = if b.textures.is_empty() {
            None
        } else {
            let mut tex_offsets = Vec::with_capacity(b.textures.len());
            for tex in &b.textures {
                let k = builder.create_string(&tex.key);
                let u = builder.create_string(&tex.url);
                tex_offsets.push(wire::TextureAsset::create(
                    &mut builder,
                    &wire::TextureAssetArgs {
                        key: Some(k),
                        url: Some(u),
                    },
                ));
            }
            Some(builder.create_vector(&tex_offsets))
        };
        board_offsets.push(wire::PublishedBoard::create(
            &mut builder,
            &wire::PublishedBoardArgs {
                id: Some(bid),
                name: Some(bname),
                canvas_snapshot: Some(snap),
                textures,
            },
        ));
    }
    let boards_vec = builder.create_vector(&board_offsets);

    let assets_vec = if pkg.assets.is_empty() {
        None
    } else {
        let mut asset_offsets = Vec::with_capacity(pkg.assets.len());
        for a in &pkg.assets {
            let k = builder.create_string(&a.key);
            let u = builder.create_string(&a.url);
            let mime = a.mime_type.as_deref().map(|s| builder.create_string(s));
            let sha = a.sha256.as_deref().map(|s| builder.create_string(s));
            asset_offsets.push(wire::PublishedAssetRef::create(
                &mut builder,
                &wire::PublishedAssetRefArgs {
                    key: Some(k),
                    url: Some(u),
                    mime_type: mime,
                    byte_len: a.byte_len,
                    sha256: sha,
                },
            ));
        }
        Some(builder.create_vector(&asset_offsets))
    };

    let root = wire::PublishedProject::create(
        &mut builder,
        &wire::PublishedProjectArgs {
            name: Some(name),
            boards: Some(boards_vec),
            draft_revision,
            runtime: None,
            project_id,
            published_slug,
            published_revision,
            exported_at_ms: pkg.exported_at_ms,
            deployment: None,
            assets: assets_vec,
        },
    );
    wire::finish_published_project_buffer(&mut builder, root);
    builder.finished_data().to_vec()
}

#[cfg(test)]
mod tests {
    use super::{
        PublishedAssetEntry, PublishedBoardEntry, PublishedProjectError, PublishedProjectPackage,
        PublishedTextureEntry, decode_published_project, encode_published_project,
    };

    #[test]
    fn dtpj_package_roundtrips_and_resolves_boards() {
        let pkg = PublishedProjectPackage {
            name: "智慧园区原生交付".to_owned(),
            project_id: Some("proj-01".to_owned()),
            published_slug: Some("smart-park".to_owned()),
            published_revision: Some("rev-1".to_owned()),
            draft_revision: None,
            exported_at_ms: 1_700_000_000_000,
            boards: vec![
                PublishedBoardEntry {
                    id: "board-home".to_owned(),
                    name: "总览".to_owned(),
                    canvas_snapshot: vec![1, 2, 3, 4],
                    textures: vec![PublishedTextureEntry {
                        key: "sky".to_owned(),
                        url: "assets/sky.hdr".to_owned(),
                    }],
                },
                PublishedBoardEntry {
                    id: "board-energy".to_owned(),
                    name: "能耗看板".to_owned(),
                    canvas_snapshot: vec![5, 6, 7, 8],
                    textures: Vec::new(),
                },
            ],
            assets: vec![PublishedAssetEntry {
                key: "turbine".to_owned(),
                url: "assets/turbine.glb".to_owned(),
                mime_type: Some("model/gltf-binary".to_owned()),
                byte_len: 1024,
                sha256: Some("abc".to_owned()),
            }],
        };

        let bytes = encode_published_project(&pkg);
        let decoded = decode_published_project(&bytes).expect("valid DTPJ");
        assert_eq!(decoded, pkg);
        assert_eq!(decoded.resolve_board_index(None).unwrap(), 0);
        assert_eq!(
            decoded.resolve_board_index(Some("board-energy")).unwrap(),
            1
        );
        assert_eq!(decoded.resolve_board_index(Some("能耗看板")).unwrap(), 1);
        assert!(matches!(
            decoded.resolve_board_index(Some("missing")),
            Err(PublishedProjectError::BoardNotFound(_))
        ));
        assert!(matches!(
            decode_published_project(b"BAD!"),
            Err(PublishedProjectError::WrongIdentifier)
        ));
    }
}
