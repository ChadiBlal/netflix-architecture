# Playback Events Flink Job

This Java 11 job consumes JSON playback events from Kafka topic `playback.events` and persists them to Cassandra keyspace `netflix_ops`.

## ID contract

The current project contract uses PostgreSQL numeric IDs:

- `profile_id`: `BIGINT` / Cassandra `bigint`
- `title_id`: `BIGINT` / Cassandra `bigint`

Do not apply the experimental UUID/TEXT table migration. The canonical Cassandra schema is `databases/cassendra_schema.cql` at the repository root.

## Prerequisites

- Docker Desktop
- The project's Kafka, Cassandra, and Flink services running through the repository Docker Compose configuration
- The `netflix_cassandra`, `netflix_flink_manager`, and `netflix_flink_worker` containers available

## Build on Windows PowerShell

From the repository root:

```powershell
cd .\backend\streaming-playback-delivery\flink-playback-job

docker run --rm -v netflix-maven-cache:/root/.m2 -v "${PWD}:/workspace" -w /workspace maven:3.9.9-eclipse-temurin-11 mvn -DskipTests clean package
```

The output JAR is:

`target/netflix-playback-flink-job-1.0.0.jar`

The POM pins the Jackson runtime components required by the job. Maven Shade warnings about overlapping metadata can be non-fatal; confirm that Maven ends with `BUILD SUCCESS`.

## Deploy to the running Flink cluster

Still in the `flink-playback-job` directory:

```powershell
docker cp .\target\netflix-playback-flink-job-1.0.0.jar netflix_flink_manager:/tmp/netflix-playback-flink-job.jar
docker exec netflix_flink_manager flink run -d -m localhost:8081 /tmp/netflix-playback-flink-job.jar
docker exec netflix_flink_manager flink list -m localhost:8081
```

The job should appear as `Netflix playback.events -> Cassandra netflix_ops` with state `RUNNING`.

## Diagnostics

```powershell
docker logs --since 5m netflix_flink_worker 2>&1
docker exec netflix_cassandra cqlsh -e "SELECT count(*) FROM netflix_ops.playback_events;"
docker exec netflix_cassandra cqlsh -e "SELECT count(*) FROM netflix_ops.viewing_history;"
docker exec netflix_cassandra cqlsh -e "SELECT count(*) FROM netflix_ops.viewing_progress;"
```

Fresh playback events should carry numeric `profileId` and `videoId` values. Old incompatible messages in Kafka can be skipped by the numeric-ID job; verify that newly generated events are persisted.

## Cancel a running job

Use the actual job ID returned by `flink list`:

```powershell
docker exec netflix_flink_manager flink cancel -m localhost:8081 <JOB_ID>
```

Do not commit Maven's generated `target/` directory or the built JAR. The source and POM are sufficient to rebuild it on another machine.
