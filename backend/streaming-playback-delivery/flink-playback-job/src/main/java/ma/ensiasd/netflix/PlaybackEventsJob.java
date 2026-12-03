package ma.ensiasd.netflix;

import com.datastax.oss.driver.api.core.CqlIdentifier;
import com.datastax.oss.driver.api.core.CqlSession;
import com.datastax.oss.driver.api.core.cql.BoundStatementBuilder;
import com.datastax.oss.driver.api.core.cql.PreparedStatement;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.flink.api.common.eventtime.WatermarkStrategy;
import org.apache.flink.api.common.serialization.SimpleStringSchema;
import org.apache.flink.configuration.Configuration;
import org.apache.flink.connector.kafka.source.KafkaSource;
import org.apache.flink.connector.kafka.source.enumerator.initializer.OffsetsInitializer;
import org.apache.flink.streaming.api.datastream.DataStream;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.streaming.api.functions.sink.RichSinkFunction;

import java.net.InetSocketAddress;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;

/**
 * Consumes playback.events and maintains the project's three netflix_ops tables.
 * The Cassandra writes are idempotent upserts; the Kafka key (userId) keeps
 * one user's events ordered within a Kafka partition.
 */
public final class PlaybackEventsJob {
    private PlaybackEventsJob() {}

    public static void main(String[] args) throws Exception {
        String brokers = env("KAFKA_BOOTSTRAP_SERVERS", "kafka:19092");
        String topic = env("KAFKA_TOPIC", "playback.events");
        String groupId = env("KAFKA_GROUP_ID", "netflix-playback-cassandra-sink-v1");

        StreamExecutionEnvironment env = StreamExecutionEnvironment.getExecutionEnvironment();
        env.setParallelism(Integer.parseInt(env("FLINK_PARALLELISM", "1")));
        env.enableCheckpointing(10_000L);

        KafkaSource<String> source = KafkaSource.<String>builder()
                .setBootstrapServers(brokers)
                .setTopics(topic)
                .setGroupId(groupId)
                .setStartingOffsets(OffsetsInitializer.earliest())
                .setValueOnlyDeserializer(new SimpleStringSchema())
                .build();

        DataStream<String> events = env.fromSource(
                source, WatermarkStrategy.noWatermarks(), "Kafka playback.events");

        events.addSink(new CassandraPlaybackSink(
                env("CASSANDRA_HOST", "cassandra"),
                Integer.parseInt(env("CASSANDRA_PORT", "9042")),
                env("CASSANDRA_DATACENTER", "datacenter1"),
                env("CASSANDRA_KEYSPACE", "netflix_ops")
        )).name("Write playback_events, viewing_history, viewing_progress");

        env.execute("Netflix playback.events -> Cassandra netflix_ops");
    }

    private static String env(String name, String fallback) {
        String value = System.getenv(name);
        return value == null || value.trim().isEmpty() ? fallback : value.trim();
    }

    public static final class CassandraPlaybackSink extends RichSinkFunction<String> {
        private final String host;
        private final int port;
        private final String datacenter;
        private final String keyspace;
        private transient CqlSession session;
        private transient ObjectMapper mapper;
        private transient PreparedStatement insertEvent;
        private transient PreparedStatement insertHistory;
        private transient PreparedStatement insertProgress;

        public CassandraPlaybackSink(String host, int port, String datacenter, String keyspace) {
            this.host = host;
            this.port = port;
            this.datacenter = datacenter;
            this.keyspace = keyspace;
        }

        @Override
        public void open(Configuration parameters) {
            session = CqlSession.builder()
                    .addContactPoint(new InetSocketAddress(host, port))
                    .withLocalDatacenter(datacenter)
                    .withKeyspace(CqlIdentifier.fromCql(keyspace))
                    .build();
            mapper = new ObjectMapper();

            insertEvent = session.prepare(
                    "INSERT INTO playback_events " +
                    "(profile_id, day, event_ts, title_id, device, event_type, pct, position_seconds) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            );
            insertHistory = session.prepare(
                    "INSERT INTO viewing_history " +
                    "(profile_id, month_bucket, watched_on, title_id, completed, device, last_watched_at, pct) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            );
            insertProgress = session.prepare(
                    "INSERT INTO viewing_progress " +
                    "(profile_id, title_id, completed, duration_seconds, last_watched_at, pct, position_seconds) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?)"
            );
            System.out.println("[flink-cassandra-sink] connected to " + host + "/" + keyspace);
        }

        @Override
        public void invoke(String json, Context context) throws Exception {
            JsonNode event;
            try {
                event = mapper.readTree(json);
            } catch (Exception ex) {
                System.err.println("[flink-cassandra-sink] skipping malformed event: " + ex.getMessage());
                return;
            }

            String profileValue = value(event, "profileId");
            String titleValue = value(event, "videoId");
            if (!isDigits(profileValue) || !isDigits(titleValue)) {
                System.err.println("[flink-cassandra-sink] skipping event: profileId and videoId must be numeric for netflix_ops. eventId="
                        + value(event, "eventId") + ", profileId=" + profileValue + ", videoId=" + titleValue);
                return;
            }

            final long profileId;
            final long titleId;
            try {
                profileId = Long.parseLong(profileValue);
                titleId = Long.parseLong(titleValue);
            } catch (NumberFormatException ex) {
                System.err.println("[flink-cassandra-sink] skipping event with out-of-range bigint id: " + ex.getMessage());
                return;
            }

            String occurredAtValue = value(event, "occurredAt");
            Instant occurredAt;
            try {
                occurredAt = Instant.parse(occurredAtValue);
            } catch (Exception ex) {
                System.err.println("[flink-cassandra-sink] skipping event with invalid occurredAt: " + occurredAtValue);
                return;
            }

            String eventType = value(event, "eventType");
            if (eventType == null || eventType.trim().isEmpty()) eventType = "unknown";
            String device = value(event, "device");
            if (device == null || device.trim().isEmpty()) device = "unknown";

            Double rawPosition = number(event.get("positionSeconds"));
            Double rawDuration = number(event.get("durationSeconds"));
            Integer position = rawPosition == null ? null : Math.max(0, (int) Math.round(rawPosition));
            Integer duration = rawDuration == null ? null : Math.max(0, (int) Math.round(rawDuration));
            Double pct = null;
            if (rawPosition != null && rawDuration != null && rawDuration > 0) {
                pct = Math.max(0.0, Math.min(100.0, (rawPosition / rawDuration) * 100.0));
            }

            LocalDate day = occurredAt.atZone(ZoneOffset.UTC).toLocalDate();
            String monthBucket = YearMonth.from(day).format(DateTimeFormatter.ofPattern("yyyy-MM"));
            boolean completed = "ended".equalsIgnoreCase(eventType);

            // 1) Append the raw event (90-day TTL is configured on the table).
            BoundStatementBuilder raw = insertEvent.boundStatementBuilder()
                    .setLong(0, profileId)
                    .setLocalDate(1, day)
                    .setInstant(2, occurredAt)
                    .setLong(3, titleId)
                    .setString(4, device)
                    .setString(5, eventType);
            setNullableDouble(raw, 6, pct);
            setNullableInt(raw, 7, position);
            session.execute(raw.build());

            // 2) Upsert one title/profile/day row in viewing_history.
            BoundStatementBuilder history = insertHistory.boundStatementBuilder()
                    .setLong(0, profileId)
                    .setString(1, monthBucket)
                    .setLocalDate(2, day)
                    .setLong(3, titleId)
                    .setBoolean(4, completed)
                    .setString(5, device)
                    .setInstant(6, occurredAt);
            setNullableDouble(history, 7, pct);
            session.execute(history.build());

            // 3) Upsert the latest progress for this profile/title.
            BoundStatementBuilder progress = insertProgress.boundStatementBuilder()
                    .setLong(0, profileId)
                    .setLong(1, titleId)
                    .setBoolean(2, completed)
                    .setInstant(4, occurredAt);
            setNullableInt(progress, 3, duration);
            setNullableDouble(progress, 5, pct);
            setNullableInt(progress, 6, position);
            session.execute(progress.build());
        }

        private static void setNullableInt(BoundStatementBuilder statement, int index, Integer value) {
            if (value == null) statement.setToNull(index);
            else statement.setInt(index, value);
        }

        private static void setNullableDouble(BoundStatementBuilder statement, int index, Double value) {
            if (value == null) statement.setToNull(index);
            else statement.setDouble(index, value);
        }

        private static Double number(JsonNode value) {
            if (value == null || value.isNull()) return null;
            if (value.isNumber()) return value.doubleValue();
            try { return Double.parseDouble(value.asText()); }
            catch (NumberFormatException ex) { return null; }
        }

        private static String value(JsonNode node, String field) {
            JsonNode value = node.get(field);
            return value == null || value.isNull() ? null : value.asText();
        }

        private static boolean isDigits(String value) {
            return value != null && value.matches("\\d{1,18}");
        }

        @Override
        public void close() {
            if (session != null) session.close();
        }
    }
}
