//! WASM bridge helpers for the pure-Rust `digitaltwin-map2d` tile & GeoJSON engine.

use digitaltwin_map2d::{
    apply_icon_postfx_rgba, apply_theme_and_filter_rgba, strip_opaque_icon_backdrop_rgba,
    tiles::{
        is_icon_texture_key, parse_icon_postfx_from_key, parse_theme_and_filter_from_tile_key,
    },
};
use wasm_bindgen::prelude::*;

use crate::twin_canvas::TwinCanvas;

fn js_err(msg: impl Into<String>) -> JsValue {
    JsValue::from_str(&msg.into())
}

#[wasm_bindgen]
impl TwinCanvas {
    /// Registers a GeoJSON `FeatureCollection` or basemap vector/label JSON document (`basemap-vectors` / `basemap-labels`) for a map scope or 6-digit adcode.
    ///
    /// # Errors
    /// Returns a JS error if the JSON payload cannot be parsed.
    pub fn map2d_register_geojson(
        &self,
        scope_or_adcode: &str,
        geojson_json: &str,
    ) -> Result<u32, JsValue> {
        let mut state = self.state.borrow_mut();
        let count = state
            .map2d
            .register_geojson(scope_or_adcode, geojson_json)
            .map_err(js_err)?;
        state.dirty_draw = true;
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    /// Registers a precomputed GIS binary payload (`DTG1`, `DTV1`, or `DTL1`) decoded off-thread
    /// by the standalone `map2d_gis_worker` WASM.
    ///
    /// # Errors
    /// Returns a JS error if the binary payload is malformed or unsupported.
    pub fn map2d_register_geo_binary(
        &self,
        scope_or_adcode: &str,
        bytes: &[u8],
    ) -> Result<u32, JsValue> {
        let mut state = self.state.borrow_mut();
        let count = state
            .map2d
            .register_geo_binary(scope_or_adcode, bytes)
            .map_err(js_err)?;
        state.dirty_draw = true;
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    /// Registers a raw or gzipped Mapbox Vector Tile v2 (`.pbf`/`.mvt`) payload (`DEF-MAP2D-07`).
    ///
    /// # Errors
    /// Returns a JS error if the payload cannot be decoded as MVT v2 protobuf.
    pub fn map2d_register_mvt_tile(&self, cache_key: &str, bytes: &[u8]) -> Result<u32, JsValue> {
        let mut state = self.state.borrow_mut();
        let count = state
            .map2d
            .register_mvt_tile(cache_key, bytes)
            .map_err(js_err)?;
        state.dirty_draw = true;
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    /// Registers a decoded RGBA tile texture for `cache_key`, applying Rust 7-theme color-grading
    /// and the 8-field `地图滤镜` encoded in `cache_key` before uploading to `egui`.
    ///
    /// # Errors
    /// Returns a JS error if dimensions are zero or RGBA byte length does not match.
    pub fn map2d_register_tile_rgba(
        &self,
        cache_key: &str,
        width: u32,
        height: u32,
        rgba: &[u8],
    ) -> Result<(), JsValue> {
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| js_err("tile dimensions overflow"))?;
        if width == 0 || height == 0 || rgba.len() != expected {
            return Err(js_err("invalid tile RGBA buffer dimensions"));
        }
        let mut graded = rgba.to_vec();
        if is_icon_texture_key(cache_key) {
            strip_opaque_icon_backdrop_rgba(&mut graded, width, height);
            if let Some((filter, blur_px, blend_mode)) = parse_icon_postfx_from_key(cache_key) {
                apply_icon_postfx_rgba(&mut graded, width, height, &filter, blur_px, blend_mode);
            }
        } else {
            let (theme, filter) = parse_theme_and_filter_from_tile_key(cache_key);
            apply_theme_and_filter_rgba(&mut graded, theme, &filter);
        }

        let mut state = self.state.borrow_mut();
        state
            .pending_images
            .insert(cache_key.to_owned(), (width, height, graded));
        state.dirty_draw = true;
        Ok(())
    }

    /// Registers an RGBA tile texture already graded off-thread by the standalone
    /// `map2d_gis_worker` WASM, avoiding main-thread pixel loops.
    ///
    /// # Errors
    /// Returns a JS error if dimensions are zero or RGBA byte length does not match.
    pub fn map2d_register_tile_rgba_pregraded(
        &self,
        cache_key: &str,
        width: u32,
        height: u32,
        rgba: &[u8],
    ) -> Result<(), JsValue> {
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| js_err("tile dimensions overflow"))?;
        if width == 0 || height == 0 || rgba.len() != expected {
            return Err(js_err("invalid tile RGBA buffer dimensions"));
        }

        let mut pixels = rgba.to_vec();
        if is_icon_texture_key(cache_key) {
            strip_opaque_icon_backdrop_rgba(&mut pixels, width, height);
            if let Some((filter, blur_px, blend_mode)) = parse_icon_postfx_from_key(cache_key) {
                apply_icon_postfx_rgba(&mut pixels, width, height, &filter, blur_px, blend_mode);
            }
        }

        let mut state = self.state.borrow_mut();
        state
            .pending_images
            .insert(cache_key.to_owned(), (width, height, pixels));
        state.dirty_draw = true;
        Ok(())
    }

    /// Marks a requested GeoJSON scope as failed after a transient error so it may retry later.
    pub fn map2d_mark_geo_failed(&self, scope_or_adcode: &str) {
        self.state
            .borrow_mut()
            .map2d
            .mark_geo_failed(scope_or_adcode);
    }

    /// Marks a requested map tile as failed so the engine falls back to local GeoJSON vectors
    /// instead of re-requesting endlessly.
    pub fn map2d_mark_tile_failed(&self, cache_key: &str) {
        let mut state = self.state.borrow_mut();
        state.map2d.mark_tile_failed(cache_key);
        state.dirty_draw = true;
    }

    /// Drains pending tile fetch requests as a JSON array of `{ layerId, key, url, preset, z, x, y }`.
    #[must_use]
    pub fn map2d_drain_tile_requests(&self) -> String {
        let reqs = self.state.borrow_mut().map2d.drain_tile_requests();
        serde_json::to_string(&reqs).unwrap_or_else(|_| "[]".to_owned())
    }

    /// Drains pending GeoJSON scope fetch requests as a JSON array of strings (e.g. `["china", "330000"]`).
    #[must_use]
    pub fn map2d_drain_geo_requests(&self) -> String {
        let reqs = self.state.borrow_mut().map2d.drain_geo_requests();
        serde_json::to_string(&reqs).unwrap_or_else(|_| "[]".to_owned())
    }

    /// Starts a smooth camera flight (default 500ms ease-out) to `(lon, lat, zoom)`.
    pub fn map2d_fly_to(&self, layer_id: &str, lon: f64, lat: f64, zoom: f64, duration_ms: f64) {
        let mut state = self.state.borrow_mut();
        let now_sec = (state.last_tick_ms - state.started_at_ms).max(0.0) / 1000.0;
        state
            .map2d
            .fly_to(layer_id, lon, lat, zoom, duration_ms, now_sec);
        state.dirty_draw = true;
    }

    /// Drills a 2D map layer down to an administrative division `adcode` with automatic fit-bounds tweening.
    pub fn map2d_drill_to(&self, layer_id: &str, adcode: &str, name: &str) {
        let mut state = self.state.borrow_mut();
        let now_sec = (state.last_tick_ms - state.started_at_ms).max(0.0) / 1000.0;
        state.map2d.drill_to(layer_id, adcode, name, now_sec);
        state.dirty_draw = true;
    }

    /// Pops one level up the 2D map drill-down stack.
    #[must_use]
    pub fn map2d_drill_back(&self, layer_id: &str) -> bool {
        let mut state = self.state.borrow_mut();
        let now_sec = (state.last_tick_ms - state.started_at_ms).max(0.0) / 1000.0;
        let ok = state.map2d.drill_back(layer_id, now_sec);
        if ok {
            state.dirty_draw = true;
        }
        ok
    }

    /// Returns JSON camera state `{"lon","lat","zoom","activeAdcode","drillDepth"}` for a map layer.
    #[must_use]
    pub fn map2d_get_camera_json(&self, layer_id: &str) -> String {
        self.state.borrow().map2d.camera_json(layer_id)
    }

    /// Pans a 2D map layer camera by screen pixels `(dx, dy)` (used by edit-mode overlay drag).
    pub fn map2d_pan(&self, layer_id: &str, dx: f32, dy: f32) {
        let mut state = self.state.borrow_mut();
        state.map2d.pan_layer(layer_id, dx, dy);
        state.dirty_draw = true;
    }

    /// Zooms a 2D map layer camera by `zoom_delta`.
    pub fn map2d_zoom(&self, layer_id: &str, zoom_delta: f64) {
        let mut state = self.state.borrow_mut();
        state.map2d.zoom_layer(layer_id, zoom_delta, None);
        state.dirty_draw = true;
    }

    /// Sets (or clears when empty) the 2D map layer currently in interactive 鲸地图 edit mode.
    pub fn map2d_set_editing_layer(&self, layer_id: &str) {
        let mut state = self.state.borrow_mut();
        let trimmed = layer_id.trim();
        state.map2d_editing_layer_id = (!trimmed.is_empty()).then(|| trimmed.to_owned());
        state.dirty_draw = true;
    }

    /// Unprojects local widget pixel coordinates `(local_x, local_y)` inside `(width, height)`
    /// back to `[lon, lat]` JSON using the live Rust Web Mercator / Plate Carrée camera.
    #[must_use]
    pub fn map2d_unproject(
        &self,
        layer_id: &str,
        local_x: f32,
        local_y: f32,
        width: f32,
        height: f32,
    ) -> String {
        self.state
            .borrow()
            .map2d
            .unproject_local(layer_id, local_x, local_y, width, height)
            .map_or_else(String::new, |[lon, lat]| format!("[{lon:.6},{lat:.6}]"))
    }
}
