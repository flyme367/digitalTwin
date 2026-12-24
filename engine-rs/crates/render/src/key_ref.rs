//! Zero-allocation borrowed composite keys for `bevy::platform::collections::{HashMap, HashSet}`.

use bevy::platform::collections::Equivalent;

/// Borrowed `(usize, &str)` key for zero-allocation lookups in
/// `HashMap<(usize, String), V>` / `HashSet<(usize, String)>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct SlotKeyRef<'a>(pub(crate) usize, pub(crate) &'a str);

impl Equivalent<(usize, String)> for SlotKeyRef<'_> {
    #[inline]
    fn equivalent(&self, key: &(usize, String)) -> bool {
        self.0 == key.0 && self.1 == key.1
    }
}

impl From<&SlotKeyRef<'_>> for (usize, String) {
    #[inline]
    fn from(value: &SlotKeyRef<'_>) -> Self {
        (value.0, value.1.to_owned())
    }
}

/// Borrowed `(&str, &str)` key for zero-allocation lookups in
/// `HashMap<(String, String), V>` / `HashSet<(String, String)>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct StrPairRef<'a>(pub(crate) &'a str, pub(crate) &'a str);

impl Equivalent<(String, String)> for StrPairRef<'_> {
    #[inline]
    fn equivalent(&self, key: &(String, String)) -> bool {
        self.0 == key.0 && self.1 == key.1
    }
}

impl From<&StrPairRef<'_>> for (String, String) {
    #[inline]
    fn from(value: &StrPairRef<'_>) -> Self {
        (value.0.to_owned(), value.1.to_owned())
    }
}

/// Borrowed `(Option<&str>, &str)` key for zero-allocation lookups in
/// `HashMap<(Option<String>, String), V>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct OptStrPairRef<'a>(pub(crate) Option<&'a str>, pub(crate) &'a str);

impl Equivalent<(Option<String>, String)> for OptStrPairRef<'_> {
    #[inline]
    fn equivalent(&self, key: &(Option<String>, String)) -> bool {
        self.0 == key.0.as_deref() && self.1 == key.1
    }
}

impl From<&OptStrPairRef<'_>> for (Option<String>, String) {
    #[inline]
    fn from(value: &OptStrPairRef<'_>) -> Self {
        (value.0.map(str::to_owned), value.1.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use std::hash::BuildHasher;

    use bevy::platform::collections::{HashMap, HashSet};

    use super::{OptStrPairRef, SlotKeyRef, StrPairRef};

    #[test]
    fn slot_key_ref_matches_owned_tuple_in_map_and_set() {
        let mut map: HashMap<(usize, String), u32> = HashMap::new();
        map.insert((2, "node-a".to_owned()), 11);
        assert_eq!(
            map.hasher().hash_one((2_usize, "node-a".to_owned())),
            map.hasher().hash_one(SlotKeyRef(2, "node-a"))
        );
        assert_eq!(map.get(&SlotKeyRef(2, "node-a")), Some(&11));
        assert_eq!(map.get(&SlotKeyRef(3, "node-a")), None);
        *map.entry_ref(&SlotKeyRef(2, "node-a")).or_insert(0) = 22;
        assert_eq!(map.get(&SlotKeyRef(2, "node-a")), Some(&22));
        map.entry_ref(&SlotKeyRef(4, "node-b")).or_insert(33);
        assert_eq!(map.remove(&SlotKeyRef(4, "node-b")), Some(33));

        let mut set: HashSet<(usize, String)> = HashSet::new();
        set.insert((0, "recv-1".to_owned()));
        assert!(set.contains(&SlotKeyRef(0, "recv-1")));
        assert!(!set.contains(&SlotKeyRef(1, "recv-1")));
    }

    #[test]
    fn str_pair_ref_matches_owned_tuple_in_map_and_set() {
        let mut map: HashMap<(String, String), u64> = HashMap::new();
        map.insert(("marker-1".to_owned(), "item-7".to_owned()), 99);
        assert_eq!(
            map.hasher()
                .hash_one(("marker-1".to_owned(), "item-7".to_owned())),
            map.hasher().hash_one(StrPairRef("marker-1", "item-7"))
        );
        assert_eq!(map.get(&StrPairRef("marker-1", "item-7")), Some(&99));
        assert_eq!(map.remove(&StrPairRef("marker-1", "item-7")), Some(99));

        let mut set: HashSet<(String, String)> = HashSet::new();
        set.insert(("marker-1".to_owned(), "item-7".to_owned()));
        assert!(set.contains(&StrPairRef("marker-1", "item-7")));
    }

    #[test]
    fn opt_str_pair_ref_matches_owned_tuple_for_none_and_some() {
        let mut map: HashMap<(Option<String>, String), u32> = HashMap::new();
        map.insert((None, "root-node".to_owned()), 1);
        map.insert((Some("layer-2".to_owned()), "child-node".to_owned()), 2);

        assert_eq!(
            map.hasher()
                .hash_one((Option::<String>::None, "root-node".to_owned())),
            map.hasher().hash_one(OptStrPairRef(None, "root-node"))
        );
        assert_eq!(
            map.hasher()
                .hash_one((Some("layer-2".to_owned()), "child-node".to_owned())),
            map.hasher()
                .hash_one(OptStrPairRef(Some("layer-2"), "child-node"))
        );
        assert_eq!(map.get(&OptStrPairRef(None, "root-node")), Some(&1));
        assert_eq!(
            map.get(&OptStrPairRef(Some("layer-2"), "child-node")),
            Some(&2)
        );
        assert_eq!(map.get(&OptStrPairRef(Some("layer-1"), "child-node")), None);
        assert_eq!(map.get(&OptStrPairRef(None, "child-node")), None);
    }
}
