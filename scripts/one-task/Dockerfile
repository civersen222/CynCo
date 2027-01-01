# A clean Debian with CynCo's release installed the way the Harness Leaderboard installs a community harness:
# the system packages it names, then one file checked by its SHA-256 and unpacked into a folder of its own.
# Built and run by scripts/one-task/run-container-check.mjs, on CI's Ubuntu runner only; the context it is given
# holds the release, its .sha256 and the check's scripts. The run has no network (`--network none`).
FROM debian:bookworm-slim

RUN apt-get -o Acquire::Retries=5 update \
  && apt-get -o Acquire::Retries=5 install -y --no-install-recommends ca-certificates curl coreutils tar unzip git bash procps ripgrep \
  && rm -rf /var/lib/apt/lists/*

COPY cynco-one-task-linux-x64.tar.gz cynco-one-task-linux-x64.tar.gz.sha256 /tmp/release/
RUN cd /tmp/release \
  && sha256sum --check --strict cynco-one-task-linux-x64.tar.gz.sha256 \
  && mkdir -p /opt/hlb/community/cynco \
  && tar -xzf cynco-one-task-linux-x64.tar.gz -C /opt/hlb/community/cynco \
  && rm -rf /tmp/release
RUN /opt/hlb/community/cynco/cynco-one-task --version
# A link to the launcher must find the install folder too.
RUN ln -s /opt/hlb/community/cynco/cynco-one-task /usr/local/bin/cynco-one-task && cd / && cynco-one-task --version

# The check is not part of what is installed.
COPY check/ /opt/cynco-check/
RUN mkdir -p /app /logs/agent
WORKDIR /app
CMD ["/opt/hlb/community/cynco/bin/bun", "--no-install", "--no-env-file", "--config=/opt/hlb/community/cynco/bunfig.toml", "/opt/cynco-check/container-check.mjs"]
