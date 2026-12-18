//! Pure FlatBuffers board helpers for `DTPJ` + `DTCD` project snapshots.

use crate::{error::ApiError, scene};

pub(crate) fn validate_dtpj_boards(dtpj_bytes: &[u8]) -> Result<(), ApiError> {
    let _ = scene::validate_dtpj(dtpj_bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate_dtpj_boards;
    use crate::scene;

    #[test]
    fn validates_dtpj_boards() {
        let bytes = scene::build_default_dtpj("b1", "Proj", "rev1");
        assert!(validate_dtpj_boards(&bytes).is_ok());
    }
}
