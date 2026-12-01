FROM ubuntu:24.04

ARG FLYWAY_VERSION=13.13.0

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl default-jre-headless postgresql-client tar \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /opt \
    && curl -fsSL "https://download.red-gate.com/maven/release/com/redgate/flyway/flyway-commandline/${FLYWAY_VERSION}/flyway-commandline-${FLYWAY_VERSION}-linux-x64.tar.gz" \
       | tar -xz -C /opt

ENV PATH="/opt/flyway-${FLYWAY_VERSION}:${PATH}"

WORKDIR /workspace

COPY platform/database/migrations/ /workspace/migrations/
COPY platform/database/bootstrap/001_create_runtime_role.sql /workspace/bootstrap/001_create_runtime_role.sql
COPY platform/database/runner/run-migrations.sh /workspace/run-migrations.sh

RUN chmod 0555 /workspace/run-migrations.sh \
    && useradd --system --uid 10001 --no-create-home runner \
    && chown -R runner:runner /workspace

USER runner

ENTRYPOINT ["/workspace/run-migrations.sh"]
