//! Shared lookup helpers for reading normalized typed values from [`TwinSceneNode::extra_props`].

use std::collections::BTreeMap;

use digitaltwin_scene::{TwinPropValue, TwinSceneNode};

/// Looks up the first non-empty trimmed string property matching `keys` in priority order.
#[must_use]
pub(crate) fn prop_str<'a>(node: &'a TwinSceneNode, keys: &[&str]) -> Option<&'a str> {
    for key in keys {
        if let Some(TwinPropValue::Str(s)) = node.extra_props.get(*key) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

/// Looks up an optional boolean property matching `keys` in priority order.
#[must_use]
pub(crate) fn prop_bool_opt(node: &TwinSceneNode, keys: &[&str]) -> Option<bool> {
    prop_map_bool(&node.extra_props, keys)
}

/// Looks up a boolean property without requiring a scene node.
#[must_use]
pub(crate) fn prop_map_bool(
    props: &BTreeMap<String, TwinPropValue>,
    keys: &[&str],
) -> Option<bool> {
    for key in keys {
        if let Some(val) = props.get(*key) {
            match val {
                TwinPropValue::Bool(b) => return Some(*b),
                TwinPropValue::Int(i) => return Some(*i != 0),
                TwinPropValue::Float(f) if f.is_finite() => return Some(*f != 0.0),
                TwinPropValue::Str(s) => {
                    let t = s.trim();
                    if t.eq_ignore_ascii_case("true")
                        || t == "1"
                        || t.eq_ignore_ascii_case("yes")
                        || t.eq_ignore_ascii_case("on")
                    {
                        return Some(true);
                    }
                    if t.eq_ignore_ascii_case("false")
                        || t == "0"
                        || t.eq_ignore_ascii_case("no")
                        || t.eq_ignore_ascii_case("off")
                    {
                        return Some(false);
                    }
                }
                _ => {}
            }
        }
    }
    None
}

/// Looks up a boolean property matching `keys` in priority order, falling back to `default_val`.
#[must_use]
pub(crate) fn prop_bool(node: &TwinSceneNode, keys: &[&str], default_val: bool) -> bool {
    prop_bool_opt(node, keys).unwrap_or(default_val)
}

/// Looks up an optional finite `f32` property matching `keys` in priority order.
#[must_use]
pub(crate) fn prop_f32_opt(node: &TwinSceneNode, keys: &[&str]) -> Option<f32> {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            match val {
                TwinPropValue::Float(v) => {
                    let f = *v as f32;
                    if f.is_finite() {
                        return Some(f);
                    }
                }
                TwinPropValue::Int(i) => return Some(*i as f32),
                TwinPropValue::Str(s) => {
                    if let Ok(parsed) = s.trim().parse::<f32>()
                        && parsed.is_finite()
                    {
                        return Some(parsed);
                    }
                }
                _ => {}
            }
        }
    }
    None
}

/// Looks up a finite `f32` property matching `keys` in priority order, falling back to `default_val`.
#[must_use]
pub(crate) fn prop_f32(node: &TwinSceneNode, keys: &[&str], default_val: f32) -> f32 {
    prop_f32_opt(node, keys).unwrap_or(default_val)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_props_respects_key_priority_and_normalizes_values() {
        let mut node = TwinSceneNode::default();
        node.extra_props
            .insert("secondary".into(), TwinPropValue::Str(" YES ".into()));
        node.extra_props
            .insert("primary".into(), TwinPropValue::Str(" Off ".into()));
        assert_eq!(prop_bool_opt(&node, &["primary", "secondary"]), Some(false));
        assert!(prop_bool(&node, &["missing", "secondary"], false));
        assert!(!prop_bool(&node, &["missing"], false));

        node.extra_props.insert(
            "unrecognized".into(),
            TwinPropValue::Str("custom-mode".into()),
        );
        node.extra_props
            .insert("fallback".into(), TwinPropValue::Bool(true));
        assert_eq!(
            prop_bool_opt(&node, &["unrecognized", "fallback"]),
            Some(true)
        );
    }

    #[test]
    fn node_props_f32_and_str_guard_non_finite_and_empty_inputs() {
        let mut node = TwinSceneNode::default();
        node.extra_props
            .insert("blank".into(), TwinPropValue::Str("   ".into()));
        node.extra_props
            .insert("name".into(), TwinPropValue::Str("  alpha ".into()));
        assert_eq!(prop_str(&node, &["blank", "name"]), Some("alpha"));

        node.extra_props
            .insert("nan".into(), TwinPropValue::Float(f64::NAN));
        node.extra_props
            .insert("overflow".into(), TwinPropValue::Float(1e300));
        node.extra_props
            .insert("str_inf".into(), TwinPropValue::Str("inf".into()));
        node.extra_props
            .insert("valid".into(), TwinPropValue::Str(" 42.5 ".into()));
        assert_eq!(
            prop_f32_opt(&node, &["nan", "overflow", "str_inf", "valid"]),
            Some(42.5)
        );
        assert_eq!(prop_f32(&node, &["nan", "overflow"], 9.0), 9.0);
    }
}
