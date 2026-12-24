//! Bounded coalescing telemetry buffer with reusable flush scratch buffers and atomic rollback
//! on channel backpressure (`ChannelFull`), shared between native host tests and WASM runtime.
#![cfg_attr(
    not(all(
        target_arch = "wasm32",
        target_os = "unknown",
        feature = "publish-realtime"
    )),
    allow(dead_code)
)]

use std::{collections::hash_map::Entry, hash::Hash};

use rustc_hash::FxHashMap;

/// Coalesces latest metric values by `K` up to a fixed capacity cap and drains them into a
/// reusable `Vec<V>` on flush, restoring every `(K, V)` entry without cloning if downstream
/// delivery reports backpressure.
pub(crate) struct TelemetryBatchBuffer<K, V> {
    map: FxHashMap<K, V>,
    keys_scratch: Vec<K>,
    values_scratch: Vec<V>,
}

impl<K, V> Default for TelemetryBatchBuffer<K, V> {
    fn default() -> Self {
        Self {
            map: FxHashMap::default(),
            keys_scratch: Vec::new(),
            values_scratch: Vec::new(),
        }
    }
}

impl<K: Eq + Hash, V> TelemetryBatchBuffer<K, V> {
    #[must_use]
    pub(crate) fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    #[cfg(test)]
    #[must_use]
    pub(crate) fn len(&self) -> usize {
        self.map.len()
    }

    /// Updates an existing entry in place or inserts a new entry if `len < cap`.
    pub(crate) fn upsert_capped(
        &mut self,
        key: K,
        cap: usize,
        update: impl FnOnce(&mut V),
        create: impl FnOnce() -> V,
    ) {
        let at_cap = self.map.len() >= cap;
        match self.map.entry(key) {
            Entry::Occupied(mut occ) => update(occ.get_mut()),
            Entry::Vacant(vac) if !at_cap => {
                vac.insert(create());
            }
            Entry::Vacant(_) => {}
        }
    }

    /// Drains all coalesced values into the reusable scratch buffer and invokes `send`.
    ///
    /// When `send` returns `true`, both scratch vectors are cleared while retaining capacity.
    /// When `send` returns `false`, every `(key, value)` pair is restored into the coalescing map
    /// so no metrics are lost under backpressure.
    pub(crate) fn flush_with(&mut self, send: impl FnOnce(&mut Vec<V>) -> bool) -> bool {
        if self.map.is_empty() {
            return false;
        }
        self.keys_scratch.clear();
        self.values_scratch.clear();
        for (key, value) in self.map.drain() {
            self.keys_scratch.push(key);
            self.values_scratch.push(value);
        }
        let sent = send(&mut self.values_scratch);
        if sent {
            self.values_scratch.clear();
            self.keys_scratch.clear();
        } else {
            debug_assert_eq!(self.keys_scratch.len(), self.values_scratch.len());
            for (key, value) in self
                .keys_scratch
                .drain(..)
                .zip(self.values_scratch.drain(..))
            {
                self.map.insert(key, value);
            }
        }
        sent
    }
}

#[cfg(test)]
mod tests {
    use super::TelemetryBatchBuffer;

    #[derive(Debug, Clone, PartialEq)]
    struct Sample {
        node_id: String,
        metric: String,
        value: f64,
    }

    #[test]
    fn cap_allows_in_place_updates_and_drops_overflow_keys() {
        let mut buf: TelemetryBatchBuffer<(u64, u64), Sample> = TelemetryBatchBuffer::default();
        for i in 0..3_u64 {
            buf.upsert_capped(
                (1, i),
                2,
                |s| s.value = 999.0,
                || Sample {
                    node_id: "pump".to_owned(),
                    metric: format!("m{i}"),
                    value: i as f64,
                },
            );
        }
        assert_eq!(buf.len(), 2);

        // Existing key at cap must still update in place without reallocating strings.
        buf.upsert_capped(
            (1, 0),
            2,
            |s| {
                s.value = 42.5;
            },
            || unreachable!("existing key must take Occupied branch"),
        );
        assert_eq!(buf.len(), 2);

        let mut flushed = Vec::new();
        assert!(buf.flush_with(|vals| {
            flushed.extend(vals.iter().cloned());
            true
        }));
        assert!(buf.is_empty());
        assert_eq!(flushed.len(), 2);
        let m0 = flushed.iter().find(|s| s.metric == "m0").expect("m0");
        assert!((m0.value - 42.5).abs() < 1e-9);
        assert!(flushed.iter().all(|s| s.metric != "m2"));
    }

    #[test]
    fn rollback_under_channel_full_retains_samples_merges_updates_and_reuses_capacity() {
        let mut buf: TelemetryBatchBuffer<(u64, u64), Sample> = TelemetryBatchBuffer::default();

        // Empty flush must not invoke callback.
        let mut called = false;
        assert!(!buf.flush_with(|_| {
            called = true;
            true
        }));
        assert!(!called);

        for i in 0..8_u64 {
            buf.upsert_capped(
                (10, i),
                16,
                |s| s.value = i as f64,
                || Sample {
                    node_id: "arm_1".to_owned(),
                    metric: format!("temp_{i}"),
                    value: i as f64,
                },
            );
        }

        // Simulate ChannelFull: caller moves vec into temporary input, fails send, restores vec, returns false.
        let mut failed_batch_len = 0;
        let ok = buf.flush_with(|values| {
            let taken = std::mem::take(values);
            failed_batch_len = taken.len();
            *values = taken;
            false
        });
        assert!(!ok);
        assert_eq!(failed_batch_len, 8);
        assert_eq!(buf.len(), 8, "all 8 unsent samples must be restored");
        let scratch_cap_after_fail = buf.values_scratch.capacity();
        assert!(scratch_cap_after_fail >= 8);

        // While backed up, overwrite metric 3 and add metric 8.
        buf.upsert_capped(
            (10, 3),
            16,
            |s| s.value = 300.0,
            || unreachable!("restored key (10, 3) must exist"),
        );
        buf.upsert_capped(
            (10, 8),
            16,
            |s| s.value = 800.0,
            || Sample {
                node_id: "arm_1".to_owned(),
                metric: "temp_8".to_owned(),
                value: 800.0,
            },
        );
        assert_eq!(buf.len(), 9);

        // Retry succeeds: all 9 samples (including restored + overwritten + newly added) are delivered.
        let mut delivered = Vec::new();
        let ok2 = buf.flush_with(|values| {
            let taken = std::mem::take(values);
            delivered.extend(taken.iter().cloned());
            *values = taken;
            true
        });
        assert!(ok2);
        assert!(buf.is_empty());
        assert_eq!(delivered.len(), 9);
        assert_eq!(
            delivered
                .iter()
                .find(|s| s.metric == "temp_3")
                .map(|s| s.value),
            Some(300.0)
        );
        assert_eq!(
            delivered
                .iter()
                .find(|s| s.metric == "temp_8")
                .map(|s| s.value),
            Some(800.0)
        );

        // Subsequent smaller flush reuses existing scratch buffer capacity without reallocation.
        let cap_before_reuse = buf.values_scratch.capacity();
        let ptr_before_reuse = buf.values_scratch.as_ptr();
        buf.upsert_capped(
            (10, 0),
            16,
            |s| s.value = 1.0,
            || Sample {
                node_id: "arm_1".to_owned(),
                metric: "temp_0".to_owned(),
                value: 1.0,
            },
        );
        let mut seen_ptr = std::ptr::null();
        assert!(buf.flush_with(|values| {
            seen_ptr = values.as_ptr();
            let taken = std::mem::take(values);
            *values = taken;
            true
        }));
        assert_eq!(seen_ptr, ptr_before_reuse);
        assert_eq!(buf.values_scratch.capacity(), cap_before_reuse);
    }
}
