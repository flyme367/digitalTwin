//! Process-local broadcast fan-out hub with optional Redis 7.4 Pub/Sub cross-instance relay.

use std::{
    borrow::Borrow,
    collections::HashMap,
    hash::Hash,
    sync::Arc,
    time::Duration,
};

use axum::body::Bytes;
use digitaltwin_protocol::realtime_wire::DtrtLane;
use futures_util::StreamExt;
use parking_lot::RwLock;
use redis::aio::ConnectionManager;
use tokio::sync::broadcast;
use uuid::Uuid;

const CHANNEL_CAPACITY: usize = 256;
const RELAY_HEADER_LEN: usize = 25; // 16-byte origin node UUID + 1-byte lane/flags + 8-byte u64le sequence

/// Broadcast event carried over local channels and Redis Pub/Sub relay.
#[derive(Debug, Clone)]
pub(crate) struct BusEvent {
    pub(crate) lane: DtrtLane,
    pub(crate) dtdf_bytes: Bytes,
    pub(crate) sequence: u64,
    pub(crate) drop_eligible: bool,
}

#[derive(Default)]
struct BusMaps {
    publications: HashMap<String, broadcast::Sender<Arc<BusEvent>>>,
    webhooks: HashMap<(String, String), broadcast::Sender<Arc<BusEvent>>>,
    rooms: HashMap<(String, String), broadcast::Sender<Arc<BusEvent>>>,
}

/// Multi-tenant realtime broadcast bus shared across WebSocket and WebTransport sessions.
pub(crate) struct RealtimeBus {
    node_id: [u8; 16],
    maps: RwLock<BusMaps>,
    redis: RwLock<Option<ConnectionManager>>,
}

impl RealtimeBus {
    pub(crate) fn new(redis: Option<ConnectionManager>) -> Self {
        Self {
            node_id: *Uuid::new_v4().as_bytes(),
            maps: RwLock::new(BusMaps::default()),
            redis: RwLock::new(redis),
        }
    }

    pub(crate) fn subscribe_publication(&self, slug: &str) -> broadcast::Receiver<Arc<BusEvent>> {
        let mut guard = self.maps.write();
        let tx = guard
            .publications
            .entry(slug.to_owned())
            .or_insert_with(|| broadcast::channel(CHANNEL_CAPACITY).0);
        tx.subscribe()
    }

    pub(crate) fn subscribe_webhook(
        &self,
        project_id: &str,
        channel: &str,
    ) -> broadcast::Receiver<Arc<BusEvent>> {
        let mut guard = self.maps.write();
        let key = (project_id.to_owned(), channel.to_owned());
        let tx = guard
            .webhooks
            .entry(key)
            .or_insert_with(|| broadcast::channel(CHANNEL_CAPACITY).0);
        tx.subscribe()
    }

    pub(crate) fn subscribe_room(
        &self,
        slug: &str,
        room_id: &str,
    ) -> broadcast::Receiver<Arc<BusEvent>> {
        let mut guard = self.maps.write();
        let key = (slug.to_owned(), room_id.to_owned());
        let tx = guard
            .rooms
            .entry(key)
            .or_insert_with(|| broadcast::channel(CHANNEL_CAPACITY).0);
        tx.subscribe()
    }

    fn publish_local_in_map<K, Q>(
        &self,
        select: impl Fn(&BusMaps) -> &HashMap<K, broadcast::Sender<Arc<BusEvent>>>,
        select_mut: impl Fn(&mut BusMaps) -> &mut HashMap<K, broadcast::Sender<Arc<BusEvent>>>,
        key: &Q,
        event: Arc<BusEvent>,
    ) -> usize
    where
        K: Borrow<Q> + Eq + Hash,
        Q: Eq + Hash + ?Sized,
    {
        let (sent, should_prune) = {
            let guard = self.maps.read();
            let Some(tx) = select(&guard).get(key) else {
                return 0;
            };
            let sent = tx.send(event).unwrap_or(0);
            (sent, tx.receiver_count() == 0)
        };
        if should_prune {
            let mut guard = self.maps.write();
            let map = select_mut(&mut guard);
            if map.get(key).is_some_and(|tx| tx.receiver_count() == 0) {
                map.remove(key);
            }
        }
        sent
    }

    pub(crate) fn publish_local_publication(&self, slug: &str, event: Arc<BusEvent>) -> usize {
        self.publish_local_in_map(|m| &m.publications, |m| &mut m.publications, slug, event)
    }

    pub(crate) fn publish_local_webhook(
        &self,
        project_id: &str,
        channel: &str,
        event: Arc<BusEvent>,
    ) -> usize {
        let key = (project_id.to_owned(), channel.to_owned());
        self.publish_local_in_map(|m| &m.webhooks, |m| &mut m.webhooks, &key, event)
    }

    pub(crate) fn publish_local_room(
        &self,
        slug: &str,
        room_id: &str,
        event: Arc<BusEvent>,
    ) -> usize {
        let key = (slug.to_owned(), room_id.to_owned());
        self.publish_local_in_map(|m| &m.rooms, |m| &mut m.rooms, &key, event)
    }

    pub(crate) async fn publish_publication(&self, slug: &str, event: Arc<BusEvent>) {
        let _ = self.publish_local_publication(slug, Arc::clone(&event));
        let redis_channel = format!("dt:rt:pub:{slug}");
        self.relay_to_redis(&redis_channel, &event).await;
    }

    pub(crate) async fn publish_webhook(
        &self,
        project_id: &str,
        channel: &str,
        event: Arc<BusEvent>,
    ) {
        let _ = self.publish_local_webhook(project_id, channel, Arc::clone(&event));
        let redis_channel = format!("dt:rt:wh:{project_id}:{channel}");
        self.relay_to_redis(&redis_channel, &event).await;
    }

    pub(crate) async fn publish_room(&self, slug: &str, room_id: &str, event: Arc<BusEvent>) {
        let _ = self.publish_local_room(slug, room_id, Arc::clone(&event));
        let redis_channel = format!("dt:rt:room:{slug}:{room_id}");
        self.relay_to_redis(&redis_channel, &event).await;
    }

    async fn relay_to_redis(&self, redis_channel: &str, event: &BusEvent) {
        let conn = self.redis.read().clone();
        let Some(mut conn) = conn else {
            return;
        };
        let payload = self.encode_relay_payload(event);
        let res: redis::RedisResult<i64> = redis::cmd("PUBLISH")
            .arg(redis_channel)
            .arg(payload)
            .query_async(&mut conn)
            .await;
        if let Err(err) = res {
            tracing::warn!(channel = redis_channel, error = %err, "realtime redis publish failed");
        }
    }

    fn encode_relay_payload(&self, event: &BusEvent) -> Vec<u8> {
        let mut out = Vec::with_capacity(RELAY_HEADER_LEN + event.dtdf_bytes.len());
        out.extend_from_slice(&self.node_id);
        let meta = event.lane.as_u8() | if event.drop_eligible { 0x80 } else { 0 };
        out.push(meta);
        out.extend_from_slice(&event.sequence.to_le_bytes());
        out.extend_from_slice(&event.dtdf_bytes);
        out
    }

    fn decode_relay_payload(&self, raw: &[u8]) -> Option<BusEvent> {
        if raw.len() <= RELAY_HEADER_LEN {
            return None;
        }
        // Ignore messages originated by this exact API process to prevent double fan-out.
        if raw[..16] == self.node_id {
            return None;
        }
        let meta = raw[16];
        let drop_eligible = (meta & 0x80) != 0;
        let lane = DtrtLane::try_from(meta & 0x7f).ok()?;
        let seq_bytes: [u8; 8] = raw[17..25].try_into().ok()?;
        let sequence = u64::from_le_bytes(seq_bytes);
        let dtdf_bytes = Bytes::copy_from_slice(&raw[RELAY_HEADER_LEN..]);
        Some(BusEvent {
            lane,
            dtdf_bytes,
            sequence,
            drop_eligible,
        })
    }

    #[cfg(test)]
    pub(crate) fn active_channel_counts(&self) -> (usize, usize, usize) {
        let guard = self.maps.read();
        (
            guard.publications.len(),
            guard.webhooks.len(),
            guard.rooms.len(),
        )
    }
}

/// Spawns a resilient Redis 7.4 Pub/Sub bridge forwarding remote-instance realtime events to `bus`.
pub(crate) fn spawn_redis_bridge(redis_url: String, bus: Arc<RealtimeBus>) {
    tokio::spawn(async move {
        let mut backoff = Duration::from_millis(250);
        loop {
            match run_redis_bridge_once(&redis_url, &bus).await {
                Ok(()) => backoff = Duration::from_millis(250),
                Err(err) => {
                    tracing::warn!(error = %err, retry_ms = backoff.as_millis(), "realtime redis bridge disconnected");
                    tokio::time::sleep(backoff).await;
                    backoff = (backoff * 2).min(Duration::from_secs(5));
                }
            }
        }
    });
}

async fn run_redis_bridge_once(redis_url: &str, bus: &RealtimeBus) -> redis::RedisResult<()> {
    let client = redis::Client::open(redis_url)?;
    let mut pubsub = client.get_async_pubsub().await?;
    pubsub
        .psubscribe(&["dt:rt:pub:*", "dt:rt:wh:*", "dt:rt:room:*"])
        .await?;
    tracing::info!("realtime redis pub/sub bridge subscribed");

    let mut stream = pubsub.into_on_message();
    while let Some(msg) = stream.next().await {
        let channel = msg.get_channel_name();
        let Ok(raw) = msg.get_payload::<Vec<u8>>() else {
            continue;
        };
        let Some(event) = bus.decode_relay_payload(&raw) else {
            continue;
        };
        let event = Arc::new(event);
        if let Some(slug) = channel.strip_prefix("dt:rt:pub:") {
            let _ = bus.publish_local_publication(slug, event);
        } else if let Some(rest) = channel.strip_prefix("dt:rt:wh:") {
            if let Some((project_id, ch)) = rest.split_once(':') {
                let _ = bus.publish_local_webhook(project_id, ch, event);
            }
        } else if let Some(rest) = channel.strip_prefix("dt:rt:room:")
            && let Some((slug, room_id)) = rest.split_once(':')
        {
            let _ = bus.publish_local_room(slug, room_id, event);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_fanout_delivers_to_all_subscribers_and_prunes_empty_channels() {
        let bus = RealtimeBus::new(None);
        let mut rx1 = bus.subscribe_webhook("p1", "ch1");
        let mut rx2 = bus.subscribe_webhook("p1", "ch1");

        let ev = Arc::new(BusEvent {
            lane: DtrtLane::TableData,
            dtdf_bytes: Bytes::from_static(b"payload"),
            sequence: 1,
            drop_eligible: false,
        });
        assert_eq!(bus.publish_local_webhook("p1", "ch1", Arc::clone(&ev)), 2);
        assert_eq!(rx1.recv().await.expect("rx1").dtdf_bytes, ev.dtdf_bytes);
        assert_eq!(rx2.recv().await.expect("rx2").dtdf_bytes, ev.dtdf_bytes);

        drop(rx1);
        drop(rx2);
        assert_eq!(bus.publish_local_webhook("p1", "ch1", ev), 0);
        assert_eq!(bus.active_channel_counts().1, 0);
    }

    #[test]
    fn relay_payload_filters_self_origin_and_roundtrips_remote_events() {
        let node_a = RealtimeBus::new(None);
        let node_b = RealtimeBus::new(None);
        let ev = BusEvent {
            lane: DtrtLane::Telemetry3d,
            dtdf_bytes: Bytes::from_static(b"DTDF-data"),
            sequence: 9,
            drop_eligible: true,
        };
        let encoded = node_a.encode_relay_payload(&ev);
        assert!(node_a.decode_relay_payload(&encoded).is_none());
        let decoded = node_b.decode_relay_payload(&encoded).expect("remote decode");
        assert_eq!(decoded.lane, DtrtLane::Telemetry3d);
        assert!(decoded.drop_eligible);
        assert_eq!(decoded.sequence, 9);
        assert_eq!(decoded.dtdf_bytes.as_ref(), b"DTDF-data");
    }
}
