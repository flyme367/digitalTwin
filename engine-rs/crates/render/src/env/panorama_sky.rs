//! ShanHaiBi `全景天空` (`摄影半球 | v4.7.14`) runtime cubemap/IBL builder, `.dds` decoder,
//! looping video sky updater, camera-following dome rotation, and sky background pick resolver.

use bevy::{
    asset::{Assets, RenderAssetUsages},
    color::{Color, ColorToComponents},
    ecs::resource::Resource,
    image::Image,
    math::{Quat, Vec3},
    platform::collections::{HashMap, HashSet},
};
use digitaltwin_scene::{
    TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneDocument, TwinSceneNode,
};

use crate::{asset_hub::BinaryAssetHub, postfx::parse_hex_color};

use super::hdr_loader::{
    DEFAULT_DIFFUSE_FACE_SIZE, DEFAULT_SKYBOX_FACE_SIZE, DEFAULT_SPECULAR_FACE_SIZE,
    DecodedHdrEquirect, HdrCubemapBundle, HdrCubemapRegistry, HdrParseError,
    build_cubemap_images_from_equirect, compute_sh_irradiance_coeffs, cube_face_uv_to_world_dir,
    downsample_face_2x, eval_sh_irradiance, f32_to_f16, make_cubemap_image, pack_rgba16f_pixel,
};

/// Dome radius (meters) matching Cetus3D / BabylonJS `PhotoDome` parallax offset behavior.
const PANORAMA_DOME_RADIUS_M: f32 = 300.0;

/// Max equirectangular width sampled from static sRGB panorama images.
const MAX_STATIC_PANO_W: u32 = 1024;
/// Max equirectangular height sampled from static sRGB panorama images.
const MAX_STATIC_PANO_H: u32 = 512;

/// Fast cubemap face size used for live looping video skies (`CanvasVideoTextures`).
const VIDEO_SKYBOX_FACE_SIZE: u32 = 128;
/// Fast diffuse irradiance cubemap face size used for live video skies.
const VIDEO_DIFFUSE_FACE_SIZE: u32 = 8;
/// Fast specular cubemap face size used for live video skies.
const VIDEO_SPECULAR_FACE_SIZE: u32 = 32;

/// Default pick distance (meters) emitted in `ObjectClicked` when picking a panoramic sky dome.
pub const DEFAULT_PANORAMA_PICK_DISTANCE_M: f32 = 200.0;

/// Texture mode configured on a `摄影半球` (`TwinNodeKind::Panorama`) node.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PanoramaTextureMode {
    /// Single equirectangular image, `.hdr`, `.dds`, or looping video (`单张贴图`).
    Single,
    /// Six-face cubemap (`立方体贴图`: `px, py, pz, nx, ny, nz`).
    Cube,
}

/// Media type configured when [`PanoramaTextureMode::Single`] is active.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PanoramaMediaKind {
    /// Static image / `.hdr` / `.dds` (`图片`).
    Image,
    /// Muted looping video texture (`视频`).
    Video,
}

/// Extracted, normalized configuration of a `TwinNodeKind::Panorama` node.
#[derive(Debug, Clone, PartialEq)]
pub struct ExtractedPanoramaConfig {
    /// Node identifier in `TwinSceneDocument::nodes`.
    pub node_id: String,
    /// Component-level `是否显示` (`enable`), independent from layer-tree `node.visible`.
    pub enabled: bool,
    /// Single vs 6-face cubemap mode (`环境贴图类型`).
    pub texture_mode: PanoramaTextureMode,
    /// Image vs video mode (`贴图类型`).
    pub media_kind: PanoramaMediaKind,
    /// Built-in preset identifier (`clear`, `sky-2`..`sky-7`).
    pub preset_id: String,
    /// Resolved single-image URL (explicit upload/URL or preset `/kits/panorama/<id>.webp`).
    pub image_url: Option<String>,
    /// Resolved video URL (`视频贴图`).
    pub video_url: Option<String>,
    /// Six cubemap face URLs in ShanHaiBi tab order `[px, py, pz, nx, ny, nz]`.
    pub cube_faces: [Option<String>; 6],
    /// Multiplicative tint hex in `单张贴图` mode (`环境颜色`, default `#ffffffff`).
    pub panorama_color: String,
    /// Additive base color hex in `立方体贴图` mode (`环境颜色`, default `#000000`).
    pub skybox_color: String,
    /// Sky texture intensity (`环境贴图强度`, `[0, 100]`, default `1.0`).
    pub intensity: f32,
    /// Optional followed camera ID (`跟随相机`).
    pub follow_camera_id: Option<String>,
    /// Whether viewport sky clicks can pick this node (`允许点击`).
    pub allow_pick: bool,
}

/// Active panoramic sky resolved for a viewport slot on the current frame.
#[derive(Debug, Clone)]
pub struct ResolvedPanoramaSky {
    /// Source `TwinSceneNode::id`.
    pub node_id: String,
    /// Whether sky background picking is enabled for this node.
    pub allow_pick: bool,
    /// Cubemap bundle (`Skybox` + diffuse/specular `EnvironmentMapLight`).
    pub bundle: HdrCubemapBundle,
    /// Brightness multiplier applied to `Skybox` (`1.0` when baked into cube faces).
    pub skybox_intensity: f32,
    /// IBL gain multiplier applied to `EnvironmentMapLight`.
    pub ibl_gain: f32,
    /// Camera-following spherical dome offset rotation.
    pub rotation: Quat,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct StaticCacheKey {
    signature: String,
    revisions: [u64; 6],
    tint_bits: [u32; 3],
    intensity_bits: u32,
}

struct DynamicVideoEntry {
    url: String,
    revision: u64,
    tint_bits: [u32; 3],
    bundle: HdrCubemapBundle,
}

/// Resource caching converted panoramic sky cubemap bundles and in-place video sky handles.
#[derive(Resource, Default)]
pub struct PanoramaCubemapCache {
    static_entries: HashMap<StaticCacheKey, HdrCubemapBundle>,
    video_entries: HashMap<String, DynamicVideoEntry>,
}

impl PanoramaCubemapCache {
    /// Resolves the topmost visible, complete `TwinNodeKind::Panorama` sky for `doc`, if any.
    pub fn resolve_for_document(
        &mut self,
        doc: &TwinSceneDocument,
        cam_pos: Vec3,
        cam_forward: Vec3,
        binary_hub: Option<&BinaryAssetHub>,
        hdr_registry: &HdrCubemapRegistry,
        images: &mut Assets<Image>,
    ) -> Option<ResolvedPanoramaSky> {
        let by_id: HashMap<&str, &TwinSceneNode> =
            doc.nodes.iter().map(|n| (n.id.as_str(), n)).collect();

        for node in doc.nodes.iter().rev() {
            if node.kind != TwinNodeKind::Panorama || !is_node_and_ancestors_visible(node, &by_id) {
                continue;
            }
            let cfg = extract_panorama_config(node);
            if !cfg.enabled {
                continue;
            }
            let rotation = compute_panorama_dome_rotation(
                doc,
                cfg.follow_camera_id.as_deref(),
                cam_pos,
                cam_forward,
            );
            let locked = matches!(
                node.extra_props.get("locked"),
                Some(TwinPropValue::Bool(true))
            );
            let allow_pick = cfg.allow_pick && node.selectable && !locked;

            match cfg.texture_mode {
                PanoramaTextureMode::Cube => {
                    if let Some(bundle) =
                        self.resolve_cube_mode(&cfg, binary_hub, hdr_registry, images)
                    {
                        return Some(ResolvedPanoramaSky {
                            node_id: cfg.node_id,
                            allow_pick,
                            bundle,
                            skybox_intensity: 1.0,
                            ibl_gain: cfg.intensity.clamp(0.0, 20.0).max(0.15),
                            rotation,
                        });
                    }
                }
                PanoramaTextureMode::Single => match cfg.media_kind {
                    PanoramaMediaKind::Video => {
                        if let Some(bundle) = self.resolve_video_mode(&cfg, binary_hub, images) {
                            return Some(ResolvedPanoramaSky {
                                node_id: cfg.node_id,
                                allow_pick,
                                bundle,
                                skybox_intensity: cfg.intensity,
                                ibl_gain: cfg.intensity.clamp(0.0, 20.0),
                                rotation,
                            });
                        }
                    }
                    PanoramaMediaKind::Image => {
                        if let Some(bundle) =
                            self.resolve_single_image_mode(&cfg, binary_hub, hdr_registry, images)
                        {
                            return Some(ResolvedPanoramaSky {
                                node_id: cfg.node_id,
                                allow_pick,
                                bundle,
                                skybox_intensity: cfg.intensity,
                                ibl_gain: cfg.intensity.clamp(0.0, 20.0),
                                rotation,
                            });
                        }
                    }
                },
            }
        }
        None
    }

    /// Builds or retrieves a cubemap bundle for built-in `场景 > 天空` in `静态天空` mode when
    /// backed by a browser-decoded sRGB image or 6-face `sky_textures_cluster`.
    #[allow(clippy::too_many_arguments)]
    pub fn resolve_static_sky_fallback(
        &mut self,
        sky_texture_type: Option<&str>,
        hdri_url: Option<&str>,
        cluster: &[String],
        sky_color: Option<&str>,
        intensity: f32,
        binary_hub: Option<&BinaryAssetHub>,
        hdr_registry: &HdrCubemapRegistry,
        images: &mut Assets<Image>,
    ) -> Option<(HdrCubemapBundle, bool)> {
        let is_multi = sky_texture_type
            .is_some_and(|t| t.eq_ignore_ascii_case("multi") || t.eq_ignore_ascii_case("cube"));
        if is_multi {
            if cluster.len() >= 6 {
                let faces: [Option<String>; 6] = std::array::from_fn(|i| {
                    let s = cluster.get(i).map(String::as_str).unwrap_or("").trim();
                    (!s.is_empty()).then(|| s.to_owned())
                });
                if faces.iter().all(Option::is_some) {
                    let synth = ExtractedPanoramaConfig {
                        node_id: "__sky__".to_owned(),
                        enabled: true,
                        texture_mode: PanoramaTextureMode::Cube,
                        media_kind: PanoramaMediaKind::Image,
                        preset_id: String::new(),
                        image_url: None,
                        video_url: None,
                        cube_faces: faces,
                        panorama_color: "#ffffffff".to_owned(),
                        skybox_color: sky_color.unwrap_or("#000000").to_owned(),
                        intensity,
                        follow_camera_id: None,
                        allow_pick: false,
                    };
                    if let Some(bundle) =
                        self.resolve_cube_mode(&synth, binary_hub, hdr_registry, images)
                    {
                        return Some((bundle, true));
                    }
                }
            }
            // In `multi` (cubemap) mode, do not fall through to a stale single-texture `hdri_url`.
            return None;
        }

        let url = hdri_url.map(str::trim).filter(|s| !s.is_empty())?;
        let add_tint = parse_linear_rgb(sky_color.unwrap_or("#000000"), [0.0, 0.0, 0.0]);
        let has_add_tint =
            add_tint[0] * 0.2126 + add_tint[1] * 0.7152 + add_tint[2] * 0.0722 > 0.004;
        let clamped_intensity = if intensity.is_finite() {
            intensity.clamp(0.0, 100.0)
        } else {
            1.0
        };
        if hdr_registry.entries.contains_key(url) {
            if !has_add_tint {
                return None;
            }
            // Official ShanHaiBi spec: when static sky has BOTH a sky texture and a non-black
            // `天空颜色`, overlay `sky_color` onto the skybox texture (cached by color & intensity).
            let eq_src = hdr_registry.equirect_sources.get(url)?;
            let cache_key = StaticCacheKey {
                signature: format!("static-hdr-add:{url}"),
                revisions: [1, 0, 0, 0, 0, 0],
                tint_bits: add_tint.map(f32::to_bits),
                intensity_bits: clamped_intensity.to_bits(),
            };
            if let Some(cached) = self.static_entries.get(&cache_key) {
                return Some((cached.clone(), true));
            }
            let overlaid = overlay_add_equirect(eq_src, clamped_intensity, add_tint);
            let (sky_img, diff_img, spec_img) = build_cubemap_images_from_equirect(
                &overlaid,
                DEFAULT_SKYBOX_FACE_SIZE,
                DEFAULT_SPECULAR_FACE_SIZE,
                DEFAULT_DIFFUSE_FACE_SIZE,
            );
            let bundle = HdrCubemapBundle {
                skybox: images.add(sky_img),
                diffuse_ibl: images.add(diff_img),
                specular_ibl: images.add(spec_img),
            };
            self.prune_static_cache_if_needed();
            self.static_entries.insert(cache_key, bundle.clone());
            return Some((bundle, true));
        }
        if has_add_tint
            && let Some(hub) = binary_hub
            && let Some((img_handle, rev)) = hub.resolve_rgba_with_revision(url)
        {
            let cache_key = StaticCacheKey {
                signature: format!("static-img-add:{url}"),
                revisions: [rev, 0, 0, 0, 0, 0],
                tint_bits: add_tint.map(f32::to_bits),
                intensity_bits: clamped_intensity.to_bits(),
            };
            if let Some(cached) = self.static_entries.get(&cache_key) {
                return Some((cached.clone(), true));
            }
            let eq = {
                let src_img = images.get(img_handle)?;
                decode_rgba_image_to_equirect(
                    src_img,
                    MAX_STATIC_PANO_W,
                    MAX_STATIC_PANO_H,
                    [1.0, 1.0, 1.0],
                )?
            };
            let overlaid = overlay_add_equirect(&eq, clamped_intensity, add_tint);
            let (sky_img, diff_img, spec_img) = build_cubemap_images_from_equirect(
                &overlaid,
                DEFAULT_SKYBOX_FACE_SIZE,
                DEFAULT_SPECULAR_FACE_SIZE,
                DEFAULT_DIFFUSE_FACE_SIZE,
            );
            let bundle = HdrCubemapBundle {
                skybox: images.add(sky_img),
                diffuse_ibl: images.add(diff_img),
                specular_ibl: images.add(spec_img),
            };
            self.prune_static_cache_if_needed();
            self.static_entries.insert(cache_key, bundle.clone());
            return Some((bundle, true));
        }
        let synth = ExtractedPanoramaConfig {
            node_id: "__sky__".to_owned(),
            enabled: true,
            texture_mode: PanoramaTextureMode::Single,
            media_kind: PanoramaMediaKind::Image,
            preset_id: String::new(),
            image_url: Some(url.to_owned()),
            video_url: None,
            cube_faces: [const { None }; 6],
            panorama_color: "#ffffffff".to_owned(),
            skybox_color: sky_color.unwrap_or("#000000").to_owned(),
            intensity: clamped_intensity,
            follow_camera_id: None,
            allow_pick: false,
        };
        self.resolve_single_image_mode(&synth, binary_hub, hdr_registry, images)
            .map(|b| (b, false))
    }

    fn resolve_single_image_mode(
        &mut self,
        cfg: &ExtractedPanoramaConfig,
        binary_hub: Option<&BinaryAssetHub>,
        hdr_registry: &HdrCubemapRegistry,
        images: &mut Assets<Image>,
    ) -> Option<HdrCubemapBundle> {
        let url = cfg.image_url.as_deref()?.trim();
        if url.is_empty() {
            return None;
        }
        let tint = parse_linear_rgb(&cfg.panorama_color, [1.0, 1.0, 1.0]);
        let tint_bits = tint.map(f32::to_bits);

        // 1. Check `.hdr` / `.dds` registry first.
        if let Some(hdr_bundle) = hdr_registry.entries.get(url) {
            let is_unit_tint = (tint[0] - 1.0).abs() < 1e-3
                && (tint[1] - 1.0).abs() < 1e-3
                && (tint[2] - 1.0).abs() < 1e-3;
            if is_unit_tint {
                return Some(hdr_bundle.clone());
            }
            if let Some(eq_src) = hdr_registry.equirect_sources.get(url) {
                let cache_key = StaticCacheKey {
                    signature: format!("hdr:{url}"),
                    revisions: [1, 0, 0, 0, 0, 0],
                    tint_bits,
                    intensity_bits: 1.0_f32.to_bits(),
                };
                if let Some(cached) = self.static_entries.get(&cache_key) {
                    return Some(cached.clone());
                }
                let tinted = tint_equirect(eq_src, tint);
                let (sky_img, diff_img, spec_img) = build_cubemap_images_from_equirect(
                    &tinted,
                    DEFAULT_SKYBOX_FACE_SIZE,
                    DEFAULT_SPECULAR_FACE_SIZE,
                    DEFAULT_DIFFUSE_FACE_SIZE,
                );
                let bundle = HdrCubemapBundle {
                    skybox: images.add(sky_img),
                    diffuse_ibl: images.add(diff_img),
                    specular_ibl: images.add(spec_img),
                };
                self.prune_static_cache_if_needed();
                self.static_entries.insert(cache_key, bundle.clone());
                return Some(bundle);
            }
            return Some(hdr_bundle.clone());
        }

        // 2. Check browser-decoded RGBA image (`BinaryAssetHub::rgba_images`).
        let hub = binary_hub?;
        let (img_handle, rev) = hub.resolve_rgba_with_revision(url)?;
        let cache_key = StaticCacheKey {
            signature: format!("img:{url}"),
            revisions: [rev, 0, 0, 0, 0, 0],
            tint_bits,
            intensity_bits: 1.0_f32.to_bits(),
        };
        if let Some(cached) = self.static_entries.get(&cache_key) {
            return Some(cached.clone());
        }

        let eq = {
            let src_img = images.get(img_handle)?;
            decode_rgba_image_to_equirect(src_img, MAX_STATIC_PANO_W, MAX_STATIC_PANO_H, tint)?
        };
        let (sky_img, diff_img, spec_img) = build_cubemap_images_from_equirect(
            &eq,
            DEFAULT_SKYBOX_FACE_SIZE,
            DEFAULT_SPECULAR_FACE_SIZE,
            DEFAULT_DIFFUSE_FACE_SIZE,
        );
        let bundle = HdrCubemapBundle {
            skybox: images.add(sky_img),
            diffuse_ibl: images.add(diff_img),
            specular_ibl: images.add(spec_img),
        };
        self.prune_static_cache_if_needed();
        self.static_entries.insert(cache_key, bundle.clone());
        Some(bundle)
    }

    fn resolve_video_mode(
        &mut self,
        cfg: &ExtractedPanoramaConfig,
        binary_hub: Option<&BinaryAssetHub>,
        images: &mut Assets<Image>,
    ) -> Option<HdrCubemapBundle> {
        let url = cfg.video_url.as_deref()?.trim();
        if url.is_empty() {
            return None;
        }
        let hub = binary_hub?;
        let (img_handle, rev) = hub.resolve_rgba_with_revision(url)?;
        let tint = parse_linear_rgb(&cfg.panorama_color, [1.0, 1.0, 1.0]);
        let tint_bits = tint.map(f32::to_bits);

        if let Some(existing) = self.video_entries.get(&cfg.node_id)
            && existing.url == url
            && existing.revision == rev
            && existing.tint_bits == tint_bits
        {
            return Some(existing.bundle.clone());
        }

        let eq = {
            let src_img = images.get(img_handle)?;
            decode_rgba_image_to_equirect(src_img, 512, 256, tint)?
        };
        let (sky_bytes, diff_bytes, spec_bytes) = build_fast_video_cubemap_bytes(&eq);

        if let Some(entry) = self.video_entries.get_mut(&cfg.node_id) {
            if let Some(mut sky_asset) = images.get_mut(&entry.bundle.skybox) {
                sky_asset.data = Some(sky_bytes);
            }
            if let Some(mut diff_asset) = images.get_mut(&entry.bundle.diffuse_ibl) {
                diff_asset.data = Some(diff_bytes);
            }
            if let Some(mut spec_asset) = images.get_mut(&entry.bundle.specular_ibl) {
                spec_asset.data = Some(spec_bytes);
            }
            entry.url = url.to_owned();
            entry.revision = rev;
            entry.tint_bits = tint_bits;
            return Some(entry.bundle.clone());
        }

        let spec_mip_count = VIDEO_SPECULAR_FACE_SIZE.trailing_zeros() + 1;
        let video_usage = RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD;
        let bundle = HdrCubemapBundle {
            skybox: images.add(make_cubemap_image(
                VIDEO_SKYBOX_FACE_SIZE,
                1,
                sky_bytes,
                video_usage,
            )),
            diffuse_ibl: images.add(make_cubemap_image(
                VIDEO_DIFFUSE_FACE_SIZE,
                1,
                diff_bytes,
                video_usage,
            )),
            specular_ibl: images.add(make_cubemap_image(
                VIDEO_SPECULAR_FACE_SIZE,
                spec_mip_count,
                spec_bytes,
                video_usage,
            )),
        };
        self.video_entries.insert(
            cfg.node_id.clone(),
            DynamicVideoEntry {
                url: url.to_owned(),
                revision: rev,
                tint_bits,
                bundle: bundle.clone(),
            },
        );
        Some(bundle)
    }

    fn resolve_cube_mode(
        &mut self,
        cfg: &ExtractedPanoramaConfig,
        binary_hub: Option<&BinaryAssetHub>,
        hdr_registry: &HdrCubemapRegistry,
        images: &mut Assets<Image>,
    ) -> Option<HdrCubemapBundle> {
        let hub = binary_hub?;
        // ShanHaiBi tab order: [0:px, 1:py, 2:pz, 3:nx, 4:ny, 5:nz].
        // GPU/wgpu cubemap layer order: [0:+X(px), 1:-X(nx), 2:+Y(py), 3:-Y(ny), 4:+Z(pz), 5:-Z(nz)].
        let gpu_order = [0_usize, 3, 1, 4, 2, 5];
        let mut urls: [&str; 6] = [""; 6];
        let mut revs = [0_u64; 6];
        for (layer_idx, &tab_idx) in gpu_order.iter().enumerate() {
            let u = cfg.cube_faces[tab_idx].as_deref()?.trim();
            if u.is_empty() {
                return None;
            }
            if let Some((_, r)) = hub.resolve_rgba_with_revision(u) {
                urls[layer_idx] = u;
                revs[layer_idx] = r;
            } else if hdr_registry.equirect_sources.contains_key(u) {
                urls[layer_idx] = u;
                revs[layer_idx] = 1;
            } else {
                return None;
            }
        }

        let add_tint = parse_linear_rgb(&cfg.skybox_color, [0.0, 0.0, 0.0]);
        let tint_bits = add_tint.map(f32::to_bits);
        let intensity = if cfg.intensity.is_finite() {
            cfg.intensity.clamp(0.0, 100.0)
        } else {
            1.0
        };
        let cache_key = StaticCacheKey {
            signature: format!(
                "cube:{}|{}|{}|{}|{}|{}",
                urls[0], urls[1], urls[2], urls[3], urls[4], urls[5]
            ),
            revisions: revs,
            tint_bits,
            intensity_bits: intensity.to_bits(),
        };
        if let Some(cached) = self.static_entries.get(&cache_key) {
            return Some(cached.clone());
        }

        let side = DEFAULT_SKYBOX_FACE_SIZE;
        let mut faces_linear: Vec<Vec<[f32; 3]>> = Vec::with_capacity(6);
        for &u in &urls {
            let face_px = if let Some((h, _)) = hub.resolve_rgba_with_revision(u) {
                let src_img = images.get(h)?;
                resample_rgba_face(src_img, side, intensity, add_tint)?
            } else {
                let eq = hdr_registry.equirect_sources.get(u)?;
                resample_equirect_face(eq, side, intensity, add_tint)
            };
            faces_linear.push(face_px);
        }

        let (sky_img, diff_img, spec_img) =
            build_cubemap_images_from_six_faces(&faces_linear, side);
        let bundle = HdrCubemapBundle {
            skybox: images.add(sky_img),
            diffuse_ibl: images.add(diff_img),
            specular_ibl: images.add(spec_img),
        };
        self.prune_static_cache_if_needed();
        self.static_entries.insert(cache_key, bundle.clone());
        Some(bundle)
    }

    fn prune_static_cache_if_needed(&mut self) {
        if self.static_entries.len() >= 24 {
            self.static_entries.clear();
        }
    }
}

/// Returns `true` if `doc` currently has at least one visible, enabled, complete `TwinNodeKind::Panorama`.
#[must_use]
pub fn has_active_panorama_node(doc: &TwinSceneDocument) -> bool {
    let by_id: HashMap<&str, &TwinSceneNode> =
        doc.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    doc.nodes.iter().rev().any(|node| {
        if node.kind != TwinNodeKind::Panorama || !is_node_and_ancestors_visible(node, &by_id) {
            return false;
        }
        let cfg = extract_panorama_config(node);
        cfg.enabled && is_panorama_config_complete(&cfg)
    })
}

/// Returns `(node_id, pick_distance)` of the active `TwinNodeKind::Panorama` node if it is
/// visible, enabled, unlocked, and has `allow_pick = true`.
#[must_use]
pub fn resolve_pickable_panorama_node(doc: &TwinSceneDocument) -> Option<(String, f32)> {
    let by_id: HashMap<&str, &TwinSceneNode> =
        doc.nodes.iter().map(|n| (n.id.as_str(), n)).collect();

    for node in doc.nodes.iter().rev() {
        if node.kind != TwinNodeKind::Panorama || !is_node_and_ancestors_visible(node, &by_id) {
            continue;
        }
        let cfg = extract_panorama_config(node);
        if !cfg.enabled || !is_panorama_config_complete(&cfg) {
            continue;
        }
        let locked = matches!(
            node.extra_props.get("locked"),
            Some(TwinPropValue::Bool(true))
        );
        if cfg.allow_pick && node.selectable && !locked {
            return Some((cfg.node_id, DEFAULT_PANORAMA_PICK_DISTANCE_M));
        }
        // Topmost active panorama disables sky picking (`allow_pick = false`), blocking lower layers.
        return None;
    }
    None
}

/// Extracts normalized [`ExtractedPanoramaConfig`] from a `TwinSceneNode` (`payload` + `extra_props`).
#[must_use]
pub fn extract_panorama_config(node: &TwinSceneNode) -> ExtractedPanoramaConfig {
    let prop_str = |keys: &[&str]| -> Option<String> {
        for &k in keys {
            if let Some(TwinPropValue::Str(s)) = node.extra_props.get(k) {
                let t = s.trim();
                if !t.is_empty() {
                    return Some(t.to_owned());
                }
            }
        }
        None
    };
    let prop_bool = |keys: &[&str], fallback: bool| -> bool {
        for &k in keys {
            if let Some(TwinPropValue::Bool(b)) = node.extra_props.get(k) {
                return *b;
            }
        }
        fallback
    };
    let prop_f32 = |keys: &[&str], fallback: f32| -> f32 {
        for &k in keys {
            match node.extra_props.get(k) {
                Some(TwinPropValue::Float(v)) if v.is_finite() => return *v as f32,
                Some(TwinPropValue::Int(v)) => return *v as f32,
                _ => {}
            }
        }
        fallback
    };

    if let Some(TwinNodePayload::Panorama {
        enabled,
        texture_mode,
        media_type,
        preset_id,
        texture_url,
        video_url,
        cube_faces,
        panorama_color,
        skybox_color,
        intensity,
        follow_camera_id,
        allow_pick,
    }) = &node.payload
    {
        let mode = if texture_mode.eq_ignore_ascii_case("multi")
            || texture_mode.eq_ignore_ascii_case("cube")
        {
            PanoramaTextureMode::Cube
        } else {
            PanoramaTextureMode::Single
        };
        let media = if media_type.eq_ignore_ascii_case("video") {
            PanoramaMediaKind::Video
        } else {
            PanoramaMediaKind::Image
        };
        let pid = if preset_id.trim().is_empty() {
            "clear".to_owned()
        } else {
            preset_id.trim().to_owned()
        };
        let explicitly_cleared = matches!(
            node.extra_props.get("panorama-texture"),
            Some(TwinPropValue::Str(s)) if s.trim().is_empty()
        );
        let resolved_img = texture_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with("resources/"))
            .map(str::to_owned)
            .or_else(|| {
                if explicitly_cleared {
                    None
                } else {
                    Some(default_preset_panorama_url(&pid))
                }
            });

        return ExtractedPanoramaConfig {
            node_id: node.id.clone(),
            enabled: *enabled,
            texture_mode: mode,
            media_kind: media,
            preset_id: pid,
            image_url: resolved_img,
            video_url: video_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
            cube_faces: cube_faces.clone(),
            panorama_color: panorama_color.clone(),
            skybox_color: skybox_color.clone(),
            intensity: if intensity.is_finite() {
                intensity.clamp(0.0, 100.0)
            } else {
                1.0
            },
            follow_camera_id: follow_camera_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
            allow_pick: *allow_pick,
        };
    }

    let raw_mode = prop_str(&["panorama-texture-type", "textureMode"]).unwrap_or_default();
    let texture_mode =
        if raw_mode.eq_ignore_ascii_case("multi") || raw_mode.eq_ignore_ascii_case("cube") {
            PanoramaTextureMode::Cube
        } else {
            PanoramaTextureMode::Single
        };
    let media_kind = match node.extra_props.get("panorama-type-video") {
        Some(TwinPropValue::Bool(true)) => PanoramaMediaKind::Video,
        Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("video") => PanoramaMediaKind::Video,
        _ => match prop_str(&["mediaType"]) {
            Some(s) if s.eq_ignore_ascii_case("video") => PanoramaMediaKind::Video,
            _ => PanoramaMediaKind::Image,
        },
    };
    let preset_id = prop_str(&["presetId", "preset"]).unwrap_or_else(|| "clear".to_owned());
    let explicitly_cleared = matches!(
        node.extra_props.get("panorama-texture"),
        Some(TwinPropValue::Str(s)) if s.trim().is_empty()
    );
    let image_url = prop_str(&["panorama-texture", "textureUrl"])
        .filter(|s| !s.starts_with("resources/"))
        .or_else(|| (!explicitly_cleared).then(|| default_preset_panorama_url(&preset_id)));

    ExtractedPanoramaConfig {
        node_id: node.id.clone(),
        enabled: prop_bool(&["enable", "enabled"], true),
        texture_mode,
        media_kind,
        preset_id,
        image_url,
        video_url: prop_str(&["panorama-texture-video", "videoUrl"]),
        cube_faces: [
            prop_str(&["cubePx", "px"]),
            prop_str(&["cubePy", "py"]),
            prop_str(&["cubePz", "pz"]),
            prop_str(&["cubeNx", "nx"]),
            prop_str(&["cubeNy", "ny"]),
            prop_str(&["cubeNz", "nz"]),
        ],
        panorama_color: prop_str(&["panorama-color", "panoramaColor"])
            .unwrap_or_else(|| "#ffffffff".to_owned()),
        skybox_color: prop_str(&["skybox-color", "skyboxColor"])
            .unwrap_or_else(|| "#000000".to_owned()),
        intensity: prop_f32(&["panorama-texture-intensity", "intensity"], 1.0).clamp(0.0, 100.0),
        follow_camera_id: prop_str(&["follow-camera", "followCameraId"]),
        allow_pick: prop_bool(&["allow-pick", "allowPick"], true),
    }
}

/// Computes the spherical `PhotoDome` view rotation when `follow_camera_id` anchors the dome to a
/// scene camera at a different world position from the current eye.
#[must_use]
pub fn compute_panorama_dome_rotation(
    doc: &TwinSceneDocument,
    follow_camera_id: Option<&str>,
    eye: Vec3,
    forward: Vec3,
) -> Quat {
    let Some(target_cam_id) = follow_camera_id
        .map(str::trim)
        .filter(|id| !id.is_empty() && *id != "@current")
    else {
        return Quat::IDENTITY;
    };

    let active_cam_id = doc
        .scene_settings
        .main_camera_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .or_else(|| doc.cameras.first().map(|c| c.id.as_str()));

    if active_cam_id == Some(target_cam_id) {
        return Quat::IDENTITY;
    }

    let Some(followed_cam) = doc.cameras.iter().find(|c| c.id == target_cam_id) else {
        return Quat::IDENTITY;
    };
    let center = Vec3::from_array(followed_cam.pose.position);
    compute_dome_offset_quat(eye, forward, center)
}

/// Computes the quaternion rotating an infinite cubemap so the view center matches a sphere of
/// radius [`PANORAMA_DOME_RADIUS_M`] anchored at `center`.
#[must_use]
pub fn compute_dome_offset_quat(eye: Vec3, forward: Vec3, center: Vec3) -> Quat {
    let fwd = forward.normalize_or(Vec3::NEG_Z);
    let offset = ((eye - center) / PANORAMA_DOME_RADIUS_M).clamp_length_max(0.99);
    if offset.length_squared() < 1e-8 {
        return Quat::IDENTITY;
    }
    let along = fwd.dot(offset);
    let disc = (1.0 - offset.length_squared() + along * along).max(0.0);
    let distance = disc.sqrt() - along;
    let direction = (offset + fwd * distance).normalize_or(fwd);
    Quat::from_rotation_arc(direction, fwd)
}

/// Returns `true` when `key`, `mime`, or magic bytes identify a DirectDraw Surface (`.dds`) file.
#[must_use]
pub fn is_dds_asset(key: &str, mime: &str, bytes: &[u8]) -> bool {
    if bytes.len() >= 4 && &bytes[0..4] == b"DDS " {
        return true;
    }
    let lower_mime = mime.to_ascii_lowercase();
    if lower_mime.contains("image/vnd-ms.dds") || lower_mime.contains("image/x-dds") {
        return true;
    }
    let clean = key
        .split(['?', '#'])
        .next()
        .unwrap_or(key)
        .trim()
        .to_ascii_lowercase();
    clean.ends_with(".dds")
}

/// Parses an uncompressed 2D equirectangular or 6-face cubemap `.dds` (DX9 or DX10) into
/// `(skybox, diffuse_ibl, specular_ibl, equirect_approx)`.
///
/// # Errors
/// Returns [`HdrParseError`] if the header is malformed, truncated, or uses an unsupported block format.
pub fn parse_dds_to_cubemap_images(
    bytes: &[u8],
) -> Result<(Image, Image, Image, DecodedHdrEquirect), HdrParseError> {
    if bytes.len() < 128 || &bytes[0..4] != b"DDS " {
        return Err(HdrParseError {
            message: "missing DDS magic header".to_owned(),
        });
    }
    let header_size = read_u32_le(bytes, 4);
    if header_size != 124 {
        return Err(HdrParseError {
            message: format!("invalid DDS header size {header_size}"),
        });
    }
    let height = read_u32_le(bytes, 12).max(1);
    let width = read_u32_le(bytes, 16).max(1);
    let mip_map_count = read_u32_le(bytes, 28).max(1);
    let pf_flags = read_u32_le(bytes, 80);
    let fourcc = &bytes[84..88];
    let rgb_bit_count = read_u32_le(bytes, 88);
    let r_mask = read_u32_le(bytes, 92);
    let caps2 = read_u32_le(bytes, 112);

    #[derive(Clone, Copy)]
    enum PixelKind {
        Rgba8Srgb,
        Rgba8Linear,
        Bgra8Srgb,
        Bgra8Linear,
        Rgba16Float,
        Rgba32Float,
    }

    let (data_offset, is_cubemap, pixel_kind) = if fourcc == b"DX10" {
        if bytes.len() < 148 {
            return Err(HdrParseError {
                message: "truncated DX10 DDS header".to_owned(),
            });
        }
        let dxgi_format = read_u32_le(bytes, 128);
        let misc_flag = read_u32_le(bytes, 136);
        let pk = match dxgi_format {
            28 => PixelKind::Rgba8Linear,
            29 => PixelKind::Rgba8Srgb,
            87 => PixelKind::Bgra8Linear,
            91 => PixelKind::Bgra8Srgb,
            10 => PixelKind::Rgba16Float,
            2 => PixelKind::Rgba32Float,
            other => {
                return Err(HdrParseError {
                    message: format!("unsupported DXGI_FORMAT {other} in DDS"),
                });
            }
        };
        (
            148_usize,
            (misc_flag & 0x4) != 0 || (caps2 & 0x200) != 0,
            pk,
        )
    } else if (pf_flags & 0x4) != 0 {
        let code = read_u32_le(bytes, 84);
        let pk = match code {
            113 => PixelKind::Rgba16Float,
            116 => PixelKind::Rgba32Float,
            _ => {
                return Err(HdrParseError {
                    message: "compressed FourCC DDS requires uncompressed RGBA/HDR export"
                        .to_owned(),
                });
            }
        };
        (128_usize, (caps2 & 0x200) != 0, pk)
    } else if (pf_flags & 0x40) != 0 && rgb_bit_count == 32 {
        let pk = if r_mask == 0x00FF_0000 {
            PixelKind::Bgra8Srgb
        } else {
            PixelKind::Rgba8Srgb
        };
        (128_usize, (caps2 & 0x200) != 0, pk)
    } else {
        return Err(HdrParseError {
            message: "unsupported DDS pixel format".to_owned(),
        });
    };

    let bytes_per_px: usize = match pixel_kind {
        PixelKind::Rgba8Srgb
        | PixelKind::Rgba8Linear
        | PixelKind::Bgra8Srgb
        | PixelKind::Bgra8Linear => 4,
        PixelKind::Rgba16Float => 8,
        PixelKind::Rgba32Float => 16,
    };

    let decode_px = |chunk: &[u8]| -> [f32; 3] {
        match pixel_kind {
            PixelKind::Rgba8Srgb => [
                srgb_u8_to_linear(chunk[0]),
                srgb_u8_to_linear(chunk[1]),
                srgb_u8_to_linear(chunk[2]),
            ],
            PixelKind::Rgba8Linear => [
                f32::from(chunk[0]) / 255.0,
                f32::from(chunk[1]) / 255.0,
                f32::from(chunk[2]) / 255.0,
            ],
            PixelKind::Bgra8Srgb => [
                srgb_u8_to_linear(chunk[2]),
                srgb_u8_to_linear(chunk[1]),
                srgb_u8_to_linear(chunk[0]),
            ],
            PixelKind::Bgra8Linear => [
                f32::from(chunk[2]) / 255.0,
                f32::from(chunk[1]) / 255.0,
                f32::from(chunk[0]) / 255.0,
            ],
            PixelKind::Rgba16Float => [
                f16_to_f32(u16::from_le_bytes([chunk[0], chunk[1]])).clamp(0.0, 65504.0),
                f16_to_f32(u16::from_le_bytes([chunk[2], chunk[3]])).clamp(0.0, 65504.0),
                f16_to_f32(u16::from_le_bytes([chunk[4], chunk[5]])).clamp(0.0, 65504.0),
            ],
            PixelKind::Rgba32Float => {
                let r = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                let g = f32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]);
                let b = f32::from_le_bytes([chunk[8], chunk[9], chunk[10], chunk[11]]);
                [
                    if r.is_finite() {
                        r.clamp(0.0, 65504.0)
                    } else {
                        0.0
                    },
                    if g.is_finite() {
                        g.clamp(0.0, 65504.0)
                    } else {
                        0.0
                    },
                    if b.is_finite() {
                        b.clamp(0.0, 65504.0)
                    } else {
                        0.0
                    },
                ]
            }
        }
    };

    // Compute byte stride across mip chain of one face/slice so 6-face cubemaps advance accurately.
    let mut face_chain_bytes = 0_usize;
    let mut mw = width;
    let mut mh = height;
    for _ in 0..mip_map_count {
        face_chain_bytes = face_chain_bytes.saturating_add(
            (mw as usize)
                .saturating_mul(mh as usize)
                .saturating_mul(bytes_per_px),
        );
        mw = (mw / 2).max(1);
        mh = (mh / 2).max(1);
    }
    let mip0_bytes = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(bytes_per_px);

    if is_cubemap && width == height {
        let needed = data_offset.saturating_add(face_chain_bytes.saturating_mul(6));
        if bytes.len() < needed {
            return Err(HdrParseError {
                message: "truncated DDS cubemap payload".to_owned(),
            });
        }
        let target_side = width.clamp(8, DEFAULT_SKYBOX_FACE_SIZE);
        let mut faces_linear = Vec::with_capacity(6);
        for face in 0..6 {
            let start = data_offset + face * face_chain_bytes;
            let raw_face = &bytes[start..start + mip0_bytes];
            let mut decoded = Vec::with_capacity((width * height) as usize);
            for chunk in raw_face.chunks_exact(bytes_per_px) {
                decoded.push(decode_px(chunk));
            }
            if width == target_side {
                faces_linear.push(decoded);
            } else {
                let mut resampled = Vec::with_capacity((target_side * target_side) as usize);
                for y in 0..target_side {
                    let sy = ((y as u64 * height as u64) / target_side as u64) as usize;
                    for x in 0..target_side {
                        let sx = ((x as u64 * width as u64) / target_side as u64) as usize;
                        resampled.push(decoded[sy * (width as usize) + sx]);
                    }
                }
                faces_linear.push(resampled);
            }
        }
        let eq = equirect_from_six_faces(&faces_linear, target_side);
        let (sky_img, diff_img, spec_img) =
            build_cubemap_images_from_six_faces(&faces_linear, target_side);
        return Ok((sky_img, diff_img, spec_img, eq));
    }

    if bytes.len() < data_offset.saturating_add(mip0_bytes) {
        return Err(HdrParseError {
            message: "truncated 2D DDS payload".to_owned(),
        });
    }
    let raw_slice = &bytes[data_offset..data_offset + mip0_bytes];
    let dst_w = width.clamp(1, MAX_STATIC_PANO_W);
    let dst_h = height.clamp(1, MAX_STATIC_PANO_H);
    let mut pixels = Vec::with_capacity((dst_w * dst_h) as usize);
    for dy in 0..dst_h {
        let sy = ((dy as u64 * height as u64) / dst_h as u64) as usize;
        for dx in 0..dst_w {
            let sx = ((dx as u64 * width as u64) / dst_w as u64) as usize;
            let off = (sy * (width as usize) + sx) * bytes_per_px;
            pixels.push(decode_px(&raw_slice[off..off + bytes_per_px]));
        }
    }
    let eq = DecodedHdrEquirect {
        width: dst_w,
        height: dst_h,
        pixels,
    };
    let (sky_img, diff_img, spec_img) = build_cubemap_images_from_equirect(
        &eq,
        DEFAULT_SKYBOX_FACE_SIZE,
        DEFAULT_SPECULAR_FACE_SIZE,
        DEFAULT_DIFFUSE_FACE_SIZE,
    );
    Ok((sky_img, diff_img, spec_img, eq))
}

fn default_preset_panorama_url(preset_id: &str) -> String {
    let safe = match preset_id.trim() {
        "clear" | "sky-2" | "sky-3" | "sky-4" | "sky-5" | "sky-6" | "sky-7" => preset_id.trim(),
        _ => "clear",
    };
    format!("/kits/panorama/{safe}.webp")
}

fn is_panorama_config_complete(cfg: &ExtractedPanoramaConfig) -> bool {
    match cfg.texture_mode {
        PanoramaTextureMode::Cube => cfg
            .cube_faces
            .iter()
            .all(|f| f.as_deref().is_some_and(|s| !s.trim().is_empty())),
        PanoramaTextureMode::Single => match cfg.media_kind {
            PanoramaMediaKind::Video => cfg
                .video_url
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty()),
            PanoramaMediaKind::Image => cfg
                .image_url
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty()),
        },
    }
}

fn is_node_and_ancestors_visible(
    node: &TwinSceneNode,
    by_id: &HashMap<&str, &TwinSceneNode>,
) -> bool {
    if !node.visible {
        return false;
    }
    let mut seen: HashSet<&str> = HashSet::new();
    seen.insert(node.id.as_str());
    let mut cursor = node.parent_id.as_deref();
    while let Some(pid) = cursor {
        if pid.is_empty() {
            break;
        }
        if !seen.insert(pid) {
            return false;
        }
        if let Some(parent) = by_id.get(pid) {
            if !parent.visible {
                return false;
            }
            cursor = parent.parent_id.as_deref();
        } else {
            break;
        }
    }
    true
}

fn parse_linear_rgb(hex: &str, fallback: [f32; 3]) -> [f32; 3] {
    let Some(col) = parse_hex_color(hex) else {
        return fallback;
    };
    let lin = col.to_linear().to_f32_array();
    [
        lin[0].clamp(0.0, 10.0),
        lin[1].clamp(0.0, 10.0),
        lin[2].clamp(0.0, 10.0),
    ]
}

fn srgb_u8_to_linear(v: u8) -> f32 {
    let s = f32::from(v) / 255.0;
    if s <= 0.04045 {
        s / 12.92
    } else {
        ((s + 0.055) / 1.055).powf(2.4)
    }
}

fn f16_to_f32(bits: u16) -> f32 {
    let sign = u32::from((bits >> 15) & 1) << 31;
    let exp = u32::from((bits >> 10) & 0x1F);
    let mant = u32::from(bits & 0x03FF);
    if exp == 0 {
        if mant == 0 {
            return f32::from_bits(sign);
        }
        let val = (mant as f32) * (2.0_f32.powi(-24));
        return if sign != 0 { -val } else { val };
    }
    if exp == 31 {
        return if mant == 0 { 65504.0 } else { 0.0 };
    }
    let f32_exp = (exp + 127 - 15) << 23;
    let f32_mant = mant << 13;
    f32::from_bits(sign | f32_exp | f32_mant)
}

fn read_u32_le(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

fn tint_equirect(src: &DecodedHdrEquirect, tint: [f32; 3]) -> DecodedHdrEquirect {
    let pixels = src
        .pixels
        .iter()
        .map(|p| {
            [
                (p[0] * tint[0]).clamp(0.0, 65504.0),
                (p[1] * tint[1]).clamp(0.0, 65504.0),
                (p[2] * tint[2]).clamp(0.0, 65504.0),
            ]
        })
        .collect();
    DecodedHdrEquirect {
        width: src.width,
        height: src.height,
        pixels,
    }
}

fn overlay_add_equirect(
    src: &DecodedHdrEquirect,
    intensity: f32,
    add_tint: [f32; 3],
) -> DecodedHdrEquirect {
    let pixels = src
        .pixels
        .iter()
        .map(|p| {
            [
                (p[0] * intensity + add_tint[0]).clamp(0.0, 65504.0),
                (p[1] * intensity + add_tint[1]).clamp(0.0, 65504.0),
                (p[2] * intensity + add_tint[2]).clamp(0.0, 65504.0),
            ]
        })
        .collect();
    DecodedHdrEquirect {
        width: src.width,
        height: src.height,
        pixels,
    }
}

fn decode_rgba_image_to_equirect(
    src: &Image,
    max_w: u32,
    max_h: u32,
    tint: [f32; 3],
) -> Option<DecodedHdrEquirect> {
    let w = src.texture_descriptor.size.width;
    let h = src.texture_descriptor.size.height;
    let data = src.data.as_ref()?;
    if w == 0 || h == 0 || data.len() < (w as usize).saturating_mul(h as usize).saturating_mul(4) {
        return None;
    }

    let dst_w = w.clamp(1, max_w);
    let dst_h = h.clamp(1, max_h);
    let mut pixels = Vec::with_capacity((dst_w * dst_h) as usize);
    for dy in 0..dst_h {
        let sy = ((dy as u64 * h as u64) / dst_h as u64) as usize;
        for dx in 0..dst_w {
            let sx = ((dx as u64 * w as u64) / dst_w as u64) as usize;
            let idx = (sy * (w as usize) + sx) * 4;
            pixels.push([
                (srgb_u8_to_linear(data[idx]) * tint[0]).clamp(0.0, 65504.0),
                (srgb_u8_to_linear(data[idx + 1]) * tint[1]).clamp(0.0, 65504.0),
                (srgb_u8_to_linear(data[idx + 2]) * tint[2]).clamp(0.0, 65504.0),
            ]);
        }
    }
    Some(DecodedHdrEquirect {
        width: dst_w,
        height: dst_h,
        pixels,
    })
}

fn build_fast_video_cubemap_bytes(eq: &DecodedHdrEquirect) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
    let sky_n = VIDEO_SKYBOX_FACE_SIZE;
    let diff_n = VIDEO_DIFFUSE_FACE_SIZE;
    let spec_n = VIDEO_SPECULAR_FACE_SIZE;

    let mut sky_bytes = Vec::with_capacity((sky_n as usize) * (sky_n as usize) * 6 * 8);
    let mut face_avg = [Vec3::ZERO; 6];

    for (face, avg) in face_avg.iter_mut().enumerate() {
        let mut sum = Vec3::ZERO;
        for py in 0..sky_n {
            let v = (py as f32 + 0.5) / (sky_n as f32);
            for px in 0..sky_n {
                let u = (px as f32 + 0.5) / (sky_n as f32);
                let dir = cube_face_uv_to_world_dir(face, u, v);
                let rgb = super::hdr_loader::sample_equirect_bilinear(eq, dir);
                sum += Vec3::from_array(rgb);
                pack_rgba16f_pixel(rgb, &mut sky_bytes);
            }
        }
        *avg = sum / ((sky_n * sky_n) as f32);
    }

    let global_avg = face_avg.iter().copied().sum::<Vec3>() / 6.0;
    let mut diff_bytes = Vec::with_capacity((diff_n as usize) * (diff_n as usize) * 6 * 8);
    for avg in &face_avg {
        let blended = avg.lerp(global_avg, 0.7).to_array();
        for _ in 0..(diff_n * diff_n) {
            pack_rgba16f_pixel(blended, &mut diff_bytes);
        }
    }

    let spec_mip_count = spec_n.trailing_zeros() + 1;
    let mut spec_bytes = Vec::new();
    for face in 0..6 {
        let mut level_pixels = Vec::with_capacity((spec_n as usize) * (spec_n as usize));
        for py in 0..spec_n {
            let v = (py as f32 + 0.5) / (spec_n as f32);
            for px in 0..spec_n {
                let u = (px as f32 + 0.5) / (spec_n as f32);
                let dir = cube_face_uv_to_world_dir(face, u, v);
                level_pixels.push(super::hdr_loader::sample_equirect_bilinear(eq, dir));
            }
        }
        let mut cur_size = spec_n as usize;
        for mip in 0..spec_mip_count {
            for px in &level_pixels {
                pack_rgba16f_pixel(*px, &mut spec_bytes);
            }
            if mip + 1 < spec_mip_count {
                let (next_px, next_sz) = downsample_face_2x(&level_pixels, cur_size);
                level_pixels = next_px;
                cur_size = next_sz;
            }
        }
    }
    let _ = f32_to_f16(1.0);
    let _ = Color::WHITE;
    (sky_bytes, diff_bytes, spec_bytes)
}

fn resample_rgba_face(
    src: &Image,
    side: u32,
    intensity: f32,
    add_tint: [f32; 3],
) -> Option<Vec<[f32; 3]>> {
    let w = src.texture_descriptor.size.width;
    let h = src.texture_descriptor.size.height;
    let data = src.data.as_ref()?;
    if w == 0 || h == 0 || data.len() < (w as usize).saturating_mul(h as usize).saturating_mul(4) {
        return None;
    }

    let mut out = Vec::with_capacity((side * side) as usize);
    let wf = w as f32;
    let hf = h as f32;
    let w_usize = w as usize;
    let h_usize = h as usize;

    for py in 0..side {
        let v = (py as f32 + 0.5) / (side as f32);
        let fy = (v * hf - 0.5).clamp(0.0, (hf - 1.0).max(0.0));
        let y0 = (fy.floor() as usize).min(h_usize.saturating_sub(1));
        let y1 = (y0 + 1).min(h_usize.saturating_sub(1));
        let ty = fy - fy.floor();

        for px in 0..side {
            let u = (px as f32 + 0.5) / (side as f32);
            let fx = (u * wf - 0.5).clamp(0.0, (wf - 1.0).max(0.0));
            let x0 = (fx.floor() as usize).min(w_usize.saturating_sub(1));
            let x1 = (x0 + 1).min(w_usize.saturating_sub(1));
            let tx = fx - fx.floor();

            let sample_px = |x: usize, y: usize| -> [f32; 3] {
                let i = (y * w_usize + x) * 4;
                [
                    srgb_u8_to_linear(data[i]),
                    srgb_u8_to_linear(data[i + 1]),
                    srgb_u8_to_linear(data[i + 2]),
                ]
            };
            let p00 = sample_px(x0, y0);
            let p10 = sample_px(x1, y0);
            let p01 = sample_px(x0, y1);
            let p11 = sample_px(x1, y1);
            let lerp = |a: f32, b: f32, t: f32| a + (b - a) * t;
            let r = lerp(lerp(p00[0], p10[0], tx), lerp(p01[0], p11[0], tx), ty);
            let g = lerp(lerp(p00[1], p10[1], tx), lerp(p01[1], p11[1], tx), ty);
            let b = lerp(lerp(p00[2], p10[2], tx), lerp(p01[2], p11[2], tx), ty);
            out.push([
                (r * intensity + add_tint[0]).clamp(0.0, 65504.0),
                (g * intensity + add_tint[1]).clamp(0.0, 65504.0),
                (b * intensity + add_tint[2]).clamp(0.0, 65504.0),
            ]);
        }
    }
    Some(out)
}

fn resample_equirect_face(
    eq: &DecodedHdrEquirect,
    side: u32,
    intensity: f32,
    add_tint: [f32; 3],
) -> Vec<[f32; 3]> {
    let mut out = Vec::with_capacity((side * side) as usize);
    for py in 0..side {
        let v = (py as f32 + 0.5) / (side as f32);
        for px in 0..side {
            let u = (px as f32 + 0.5) / (side as f32);
            let dir = cube_face_uv_to_world_dir(4, u, v);
            let rgb = super::hdr_loader::sample_equirect_bilinear(eq, dir);
            out.push([
                (rgb[0] * intensity + add_tint[0]).clamp(0.0, 65504.0),
                (rgb[1] * intensity + add_tint[1]).clamp(0.0, 65504.0),
                (rgb[2] * intensity + add_tint[2]).clamp(0.0, 65504.0),
            ]);
        }
    }
    out
}

fn sample_six_faces_dir(faces: &[Vec<[f32; 3]>], side: u32, dir: Vec3) -> [f32; 3] {
    // Undo Bevy's left-handed `dir.z = -dir.z` to recover GPU cube ray `(rx, ry, rz)`.
    let rx = dir.x;
    let ry = dir.y;
    let rz = -dir.z;
    let ax = rx.abs();
    let ay = ry.abs();
    let az = rz.abs();

    let (face, uvc_x, uvc_y) = if ax >= ay && ax >= az {
        let ma = ax.max(1e-6);
        if rx >= 0.0 {
            (0_usize, -rz / ma, -ry / ma)
        } else {
            (1_usize, rz / ma, -ry / ma)
        }
    } else if ay >= ax && ay >= az {
        let ma = ay.max(1e-6);
        if ry >= 0.0 {
            (2_usize, rx / ma, rz / ma)
        } else {
            (3_usize, rx / ma, -rz / ma)
        }
    } else {
        let ma = az.max(1e-6);
        if rz >= 0.0 {
            (4_usize, rx / ma, -ry / ma)
        } else {
            (5_usize, -rx / ma, -ry / ma)
        }
    };

    let u = (uvc_x * 0.5 + 0.5).clamp(0.0, 1.0);
    let v = (uvc_y * 0.5 + 0.5).clamp(0.0, 1.0);
    let max_i = side.saturating_sub(1);
    let x = ((u * (side as f32)).floor() as u32).min(max_i) as usize;
    let y = ((v * (side as f32)).floor() as u32).min(max_i) as usize;
    faces[face][y * (side as usize) + x]
}

fn equirect_from_six_faces(faces: &[Vec<[f32; 3]>], side: u32) -> DecodedHdrEquirect {
    let eq_w = 128_u32;
    let eq_h = 64_u32;
    let mut pixels = Vec::with_capacity((eq_w * eq_h) as usize);
    for iy in 0..eq_h {
        let theta = ((iy as f32 + 0.5) / (eq_h as f32)) * std::f32::consts::PI;
        let sin_t = theta.sin();
        let cos_t = theta.cos();
        for ix in 0..eq_w {
            let phi = ((ix as f32 + 0.5) / (eq_w as f32) - 0.5) * std::f32::consts::TAU;
            let dir = Vec3::new(sin_t * phi.cos(), cos_t, sin_t * phi.sin());
            pixels.push(sample_six_faces_dir(faces, side, dir));
        }
    }
    DecodedHdrEquirect {
        width: eq_w,
        height: eq_h,
        pixels,
    }
}

fn build_cubemap_images_from_six_faces(
    faces: &[Vec<[f32; 3]>],
    side: u32,
) -> (Image, Image, Image) {
    let sky_n = side.max(4);
    let mut sky_bytes = Vec::with_capacity((sky_n as usize) * (sky_n as usize) * 6 * 8);
    for face_pixels in faces.iter().take(6) {
        for px in face_pixels {
            pack_rgba16f_pixel(*px, &mut sky_bytes);
        }
    }
    let sky_img = make_cubemap_image(sky_n, 1, sky_bytes, RenderAssetUsages::RENDER_WORLD);

    let approx_eq = equirect_from_six_faces(faces, sky_n);
    let sh_coeffs = compute_sh_irradiance_coeffs(&approx_eq);
    let diff_n = DEFAULT_DIFFUSE_FACE_SIZE;
    let mut diff_bytes = Vec::with_capacity((diff_n as usize) * (diff_n as usize) * 6 * 8);
    for face in 0..6 {
        for py in 0..diff_n {
            let v = (py as f32 + 0.5) / (diff_n as f32);
            for px in 0..diff_n {
                let u = (px as f32 + 0.5) / (diff_n as f32);
                let dir = cube_face_uv_to_world_dir(face, u, v);
                pack_rgba16f_pixel(eval_sh_irradiance(&sh_coeffs, dir), &mut diff_bytes);
            }
        }
    }
    let diff_img = make_cubemap_image(diff_n, 1, diff_bytes, RenderAssetUsages::RENDER_WORLD);

    let spec_n = DEFAULT_SPECULAR_FACE_SIZE.min(sky_n.next_power_of_two());
    let mip_count = spec_n.trailing_zeros() + 1;
    let mut spec_bytes = Vec::new();
    for face_src in faces.iter().take(6) {
        let mut level_pixels = if sky_n == spec_n {
            face_src.clone()
        } else {
            let mut base = Vec::with_capacity((spec_n * spec_n) as usize);
            for y in 0..spec_n {
                let sy = ((y as u64 * sky_n as u64) / spec_n as u64) as usize;
                for x in 0..spec_n {
                    let sx = ((x as u64 * sky_n as u64) / spec_n as u64) as usize;
                    base.push(face_src[sy * (sky_n as usize) + sx]);
                }
            }
            base
        };
        let mut cur_size = spec_n as usize;
        for mip in 0..mip_count {
            for px in &level_pixels {
                pack_rgba16f_pixel(*px, &mut spec_bytes);
            }
            if mip + 1 < mip_count {
                let (next_px, next_sz) = downsample_face_2x(&level_pixels, cur_size);
                level_pixels = next_px;
                cur_size = next_sz;
            }
        }
    }
    let spec_img = make_cubemap_image(
        spec_n,
        mip_count,
        spec_bytes,
        RenderAssetUsages::RENDER_WORLD,
    );

    (sky_img, diff_img, spec_img)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use bevy::render::render_resource::{Extent3d, TextureDimension, TextureFormat};
    use digitaltwin_scene::{CameraPose, TwinCameraDef};

    use super::*;

    fn make_panorama_node(
        id: &str,
        parent_id: Option<&str>,
        visible: bool,
        enabled: bool,
        preset_id: &str,
    ) -> TwinSceneNode {
        TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            parent_id: parent_id.map(str::to_owned),
            kind: TwinNodeKind::Panorama,
            visible,
            night_only: false,
            selectable: true,
            highlight_on_pick: false,
            highlight_color: None,
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            independent_origin: None,
            material_id: None,
            cast_shadows: false,
            receive_shadows: false,
            opacity: 1.0,
            collision: false,
            popup: None,
            distance_check: None,
            frustum_check: false,
            children: Vec::new(),
            payload: Some(TwinNodePayload::Panorama {
                enabled,
                texture_mode: "single".to_owned(),
                media_type: "image".to_owned(),
                preset_id: preset_id.to_owned(),
                texture_url: None,
                video_url: None,
                cube_faces: [const { None }; 6],
                panorama_color: "#ffffffff".to_owned(),
                skybox_color: "#000000".to_owned(),
                intensity: 1.2,
                follow_camera_id: Some("cam-orbit".to_owned()),
                allow_pick: true,
            }),
            extra_props: BTreeMap::new(),
            ..TwinSceneNode::default()
        }
    }

    #[test]
    fn resolves_topmost_visible_complete_panorama_and_falls_back_on_hide() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let hdr_reg = HdrCubemapRegistry::default();
        let mut pending_bin = HashMap::new();
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert(
            "/kits/panorama/clear.webp".to_owned(),
            (2, 1, vec![60, 140, 230, 255, 80, 160, 240, 255]),
        );
        pending_rgba.insert(
            "/kits/panorama/sky-2.webp".to_owned(),
            (2, 1, vec![220, 140, 80, 255, 200, 120, 60, 255]),
        );
        hub.ingest_pending_assets(&mut pending_bin, &pending_rgba, None, &mut images);

        let mut doc = TwinSceneDocument {
            cameras: vec![
                TwinCameraDef {
                    id: "cam-main".to_owned(),
                    pose: CameraPose {
                        position: [0.0, 12.0, 30.0],
                        target: [0.0, 0.0, 0.0],
                    },
                    ..TwinCameraDef::default()
                },
                TwinCameraDef {
                    id: "cam-orbit".to_owned(),
                    pose: CameraPose {
                        position: [50.0, 20.0, 0.0],
                        target: [0.0, 0.0, 0.0],
                    },
                    ..TwinCameraDef::default()
                },
            ],
            ..TwinSceneDocument::default()
        };
        doc.scene_settings.main_camera_id = Some("cam-main".to_owned());

        let mut folder = make_panorama_node("group-panorama", None, true, true, "clear");
        folder.name = "全景层".to_owned();
        folder.kind = TwinNodeKind::TransformGroup;
        folder.payload = None;
        folder.visible = true;
        let sky1 = make_panorama_node("pano-1", Some("group-panorama"), true, true, "clear");
        let mut sky2 = make_panorama_node("pano-2", Some("group-panorama"), true, true, "sky-2");
        doc.nodes = vec![folder, sky1, sky2.clone()];

        let mut cache = PanoramaCubemapCache::default();
        let resolved = cache
            .resolve_for_document(
                &doc,
                Vec3::new(0.0, 12.0, 30.0),
                Vec3::NEG_Z,
                Some(&hub),
                &hdr_reg,
                &mut images,
            )
            .expect("should resolve sky-2");
        assert_eq!(resolved.node_id, "pano-2");
        assert_ne!(resolved.rotation, Quat::IDENTITY);
        assert_eq!(
            resolve_pickable_panorama_node(&doc).map(|(id, _)| id),
            Some("pano-2".to_owned())
        );

        // Hiding sky-2 via `enable = false` falls back to sky-1 (`晴空`).
        if let Some(TwinNodePayload::Panorama { enabled, .. }) = &mut sky2.payload {
            *enabled = false;
        }
        doc.nodes[2] = sky2;
        let fallback = cache
            .resolve_for_document(
                &doc,
                Vec3::new(0.0, 12.0, 30.0),
                Vec3::NEG_Z,
                Some(&hub),
                &hdr_reg,
                &mut images,
            )
            .expect("should fall back to pano-1");
        assert_eq!(fallback.node_id, "pano-1");

        // Hiding parent `全景层` hides all children cleanly.
        doc.nodes[0].visible = false;
        assert!(
            cache
                .resolve_for_document(
                    &doc,
                    Vec3::new(0.0, 12.0, 30.0),
                    Vec3::NEG_Z,
                    Some(&hub),
                    &hdr_reg,
                    &mut images,
                )
                .is_none()
        );
    }

    #[test]
    fn parses_dx10_dds_cubemap_and_2d_rgba() {
        let side = 4_u32;
        let stride = side * 4;
        let face_bytes = (side * stride) as usize;
        let mut bytes = vec![0_u8; 148 + 6 * face_bytes];
        let write_u32 = |buf: &mut [u8], off: usize, val: u32| {
            buf[off..off + 4].copy_from_slice(&val.to_le_bytes());
        };
        write_u32(&mut bytes, 0, 0x2053_4444); // "DDS "
        write_u32(&mut bytes, 4, 124);
        write_u32(&mut bytes, 8, 0x100F);
        write_u32(&mut bytes, 12, side);
        write_u32(&mut bytes, 16, side);
        write_u32(&mut bytes, 20, stride);
        write_u32(&mut bytes, 76, 32);
        write_u32(&mut bytes, 80, 4);
        write_u32(&mut bytes, 84, 0x3031_5844); // "DX10"
        write_u32(&mut bytes, 108, 0x1008);
        write_u32(&mut bytes, 112, 0xFE00);
        write_u32(&mut bytes, 128, 29); // R8G8B8A8_UNORM_SRGB
        write_u32(&mut bytes, 132, 3);
        write_u32(&mut bytes, 136, 4); // RESOURCE_MISC_TEXTURECUBE
        write_u32(&mut bytes, 140, 1);

        for px in bytes[148..].as_chunks_mut::<4>().0 {
            px.copy_from_slice(&[120, 180, 240, 255]);
        }
        let (sky, diff, spec, eq) =
            parse_dds_to_cubemap_images(&bytes).expect("DX10 DDS cubemap must decode");
        assert_eq!(sky.texture_descriptor.size.depth_or_array_layers, 6);
        assert_eq!(diff.texture_descriptor.size.depth_or_array_layers, 6);
        assert_eq!(spec.texture_descriptor.size.depth_or_array_layers, 6);
        assert_eq!(sky.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(diff.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert_eq!(spec.asset_usage, RenderAssetUsages::RENDER_WORLD);
        assert!(eq.width > 0 && eq.height > 0);

        let _ = Image::new(
            Extent3d::default(),
            TextureDimension::D2,
            vec![255, 255, 255, 255],
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::MAIN_WORLD,
        );
    }

    #[test]
    fn resolves_six_face_cubemap_and_respects_allow_pick_and_lock_blocking() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let hdr_reg = HdrCubemapRegistry::default();
        let mut pending_bin = HashMap::new();
        let mut pending_rgba = HashMap::new();
        let face_urls = [
            "/kits/assets/px.png",
            "/kits/assets/py.png",
            "/kits/assets/pz.png",
            "/kits/assets/nx.png",
            "/kits/assets/ny.png",
            "/kits/assets/nz.png",
        ];
        for url in face_urls {
            pending_rgba.insert(url.to_owned(), (2, 2, [100, 160, 220, 255].repeat(4)));
        }
        hub.ingest_pending_assets(&mut pending_bin, &pending_rgba, None, &mut images);

        let mut cube_node = make_panorama_node("pano-cube", None, true, true, "clear");
        cube_node.payload = Some(TwinNodePayload::Panorama {
            enabled: true,
            texture_mode: "multi".to_owned(),
            media_type: "image".to_owned(),
            preset_id: "clear".to_owned(),
            texture_url: None,
            video_url: None,
            cube_faces: face_urls.map(|s| Some(s.to_owned())),
            panorama_color: "#ffffffff".to_owned(),
            skybox_color: "#112233".to_owned(),
            intensity: 1.5,
            follow_camera_id: None,
            allow_pick: false,
        });

        let mut lower_node = make_panorama_node("pano-lower", None, true, true, "clear");
        lower_node
            .extra_props
            .insert("locked".to_owned(), TwinPropValue::Bool(true));

        let doc = TwinSceneDocument {
            nodes: vec![lower_node, cube_node],
            ..TwinSceneDocument::default()
        };

        let mut cache = PanoramaCubemapCache::default();
        let resolved = cache
            .resolve_for_document(
                &doc,
                Vec3::ZERO,
                Vec3::NEG_Z,
                Some(&hub),
                &hdr_reg,
                &mut images,
            )
            .expect("should resolve 6-face cubemap panorama");
        assert_eq!(resolved.node_id, "pano-cube");
        assert!(!resolved.allow_pick);
        assert!(has_active_panorama_node(&doc));
        assert!(resolve_pickable_panorama_node(&doc).is_none());
    }

    #[test]
    fn static_sky_overlays_non_black_sky_color_onto_hdr_texture() {
        let mut images = Assets::<Image>::default();
        let mut hdr_reg = HdrCubemapRegistry::default();
        let url = "/kits/hdr/base-dark.hdr";
        let eq = DecodedHdrEquirect {
            width: 4,
            height: 2,
            pixels: vec![[0.1, 0.1, 0.1]; 8],
        };
        let (sky_img, diff_img, spec_img) = build_cubemap_images_from_equirect(&eq, 4, 4, 4);
        hdr_reg.entries.insert(
            url.to_owned(),
            HdrCubemapBundle {
                skybox: images.add(sky_img),
                diffuse_ibl: images.add(diff_img),
                specular_ibl: images.add(spec_img),
            },
        );
        hdr_reg.equirect_sources.insert(url.to_owned(), eq);

        let mut cache = PanoramaCubemapCache::default();

        // Black `#000000` sky_color needs no additive overlay, delegating to base `hdr_registry`.
        assert!(
            cache
                .resolve_static_sky_fallback(
                    Some("single"),
                    Some(url),
                    &[],
                    Some("#000000"),
                    1.0,
                    None,
                    &hdr_reg,
                    &mut images,
                )
                .is_none()
        );

        // Non-black `#ff0000` sky_color overlays onto the HDR skybox and caches the handle.
        let (bundle1, is_overlay) = cache
            .resolve_static_sky_fallback(
                Some("single"),
                Some(url),
                &[],
                Some("#ff0000"),
                1.0,
                None,
                &hdr_reg,
                &mut images,
            )
            .expect("non-black sky_color must produce overlaid static skybox");
        assert!(is_overlay);
        let (bundle2, _) = cache
            .resolve_static_sky_fallback(
                Some("single"),
                Some(url),
                &[],
                Some("#ff0000"),
                1.0,
                None,
                &hdr_reg,
                &mut images,
            )
            .expect("cached overlaid skybox must resolve");
        assert_eq!(bundle1.skybox, bundle2.skybox);

        let overlaid_img = images
            .get(&bundle1.skybox)
            .expect("overlaid skybox image must exist");
        let data = overlaid_img.data.as_deref().expect("skybox pixel bytes");
        // Rgba16Float: 8 bytes per texel (r, g, b, a as f16 LE).
        let r = f16_to_f32(u16::from_le_bytes([data[0], data[1]]));
        let g = f16_to_f32(u16::from_le_bytes([data[2], data[3]]));
        let b = f16_to_f32(u16::from_le_bytes([data[4], data[5]]));
        assert!(
            r > 0.8 && g < 0.25 && b < 0.25,
            "red additive overlay must raise red ({r}) well above green ({g}) and blue ({b})"
        );

        // Switching to `multi` (cubemap) mode with incomplete cluster must NOT fall back to stale single `hdri_url`.
        let sparse_cluster = vec![
            String::new(),
            "/api/project-assets/py.png".to_owned(),
            String::new(),
            String::new(),
            String::new(),
            "/api/project-assets/nz.png".to_owned(),
        ];
        assert!(
            cache
                .resolve_static_sky_fallback(
                    Some("multi"),
                    Some(url),
                    &sparse_cluster,
                    Some("#ff0000"),
                    1.0,
                    None,
                    &hdr_reg,
                    &mut images,
                )
                .is_none(),
            "incomplete multi cubemap must not leak stale single-texture hdri_url"
        );
    }

    #[test]
    fn video_panorama_retains_main_world_usage_for_in_place_frame_updates() {
        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let hdr_reg = HdrCubemapRegistry::default();
        let video_url = "/api/project-assets/sky-loop.mp4".to_owned();

        let mut frame1 = HashMap::new();
        frame1.insert(video_url.clone(), (4, 2, [40, 80, 200, 255].repeat(8)));
        hub.ingest_pending_assets(&mut HashMap::new(), &frame1, None, &mut images);

        let mut node = make_panorama_node("pano-video", None, true, true, "clear");
        node.payload = Some(TwinNodePayload::Panorama {
            enabled: true,
            texture_mode: "panorama".to_owned(),
            media_type: "video".to_owned(),
            preset_id: String::new(),
            texture_url: None,
            video_url: Some(video_url.clone()),
            cube_faces: [None, None, None, None, None, None],
            panorama_color: "#ffffffff".to_owned(),
            skybox_color: "#000000".to_owned(),
            intensity: 1.0,
            follow_camera_id: None,
            allow_pick: false,
        });
        let doc = TwinSceneDocument {
            nodes: vec![node],
            ..TwinSceneDocument::default()
        };

        let mut cache = PanoramaCubemapCache::default();
        let first = cache
            .resolve_for_document(
                &doc,
                Vec3::ZERO,
                Vec3::NEG_Z,
                Some(&hub),
                &hdr_reg,
                &mut images,
            )
            .expect("video panorama frame 1");
        let expected_usage = RenderAssetUsages::RENDER_WORLD | RenderAssetUsages::MAIN_WORLD;
        assert_eq!(
            images
                .get(&first.bundle.skybox)
                .expect("skybox")
                .asset_usage,
            expected_usage
        );
        assert_eq!(
            images
                .get(&first.bundle.diffuse_ibl)
                .expect("diffuse")
                .asset_usage,
            expected_usage
        );
        assert_eq!(
            images
                .get(&first.bundle.specular_ibl)
                .expect("specular")
                .asset_usage,
            expected_usage
        );

        let mut frame2 = HashMap::new();
        frame2.insert(video_url, (4, 2, [220, 40, 40, 255].repeat(8)));
        hub.ingest_pending_assets(&mut HashMap::new(), &frame2, None, &mut images);
        let second = cache
            .resolve_for_document(
                &doc,
                Vec3::ZERO,
                Vec3::NEG_Z,
                Some(&hub),
                &hdr_reg,
                &mut images,
            )
            .expect("video panorama frame 2");
        assert_eq!(first.bundle.skybox, second.bundle.skybox);
    }
}
