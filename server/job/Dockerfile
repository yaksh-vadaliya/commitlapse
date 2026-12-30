# The container that reads one repository. Build from the project's root:
#   docker build -f server/job/Dockerfile -t gittime-job .
FROM debian:trixie-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates clang curl git lld
# Blood's installer checks the download against its published SHA-256.
RUN curl -fsSL https://raw.githubusercontent.com/anomalyco/blood/v0.0.26/tools/install/install.sh -o /install.sh \
  && sh /install.sh --version 0.0.26
WORKDIR /src
COPY commitlapse/*.blood commitlapse/package.lock ./
RUN PATH="$HOME/.blood/bin:$PATH" blood build commitlapse.main -o /commitlapse

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --uid 10001 --no-create-home job \
  && install -d -o job -g job -m 700 /work
COPY --from=build /commitlapse /usr/local/bin/commitlapse
COPY server/job/job.sh /usr/local/bin/job
USER job
WORKDIR /work
ENTRYPOINT ["/bin/sh", "/usr/local/bin/job"]
