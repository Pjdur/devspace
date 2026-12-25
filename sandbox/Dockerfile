FROM debian:bookworm-slim

ARG NODE_VERSION=22.11.0
ARG GO_VERSION=1.23.4
ARG TARGETARCH

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

RUN apt-get update && apt-get install -y --no-install-recommends \
      bash \
      bash-completion \
      ca-certificates \
      cargo \
      curl \
      gcc \
      git \
      less \
      libc6-dev \
      procps \
      python3 \
      python3-pip \
      python3-venv \
      rustc \
      xz-utils \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/bin/python3 /usr/local/bin/python

RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      amd64) node_arch=x64 ;; \
      arm64) node_arch=arm64 ;; \
      *) echo "Unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 \
      "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" \
      -o /tmp/node.tar.xz; \
    tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1; \
    rm /tmp/node.tar.xz

RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      amd64) go_arch=amd64 ;; \
      arm64) go_arch=arm64 ;; \
      *) echo "Unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 \
      "https://go.dev/dl/go${GO_VERSION}.linux-${go_arch}.tar.gz" \
      -o /tmp/go.tar.gz; \
    tar -C /usr/local -xzf /tmp/go.tar.gz; \
    rm /tmp/go.tar.gz

RUN useradd --create-home --uid 1000 --user-group --shell /bin/bash sandbox \
    && mkdir -p /etc/sandbox \
    && printf '%s\n' \
      '[ -f /etc/bash_completion ] && . /etc/bash_completion' \
      'shopt -s checkwinsize' \
      "alias ls='ls --color=auto'" \
      "alias grep='grep --color=auto'" \
      'export HISTFILE=/home/sandbox/.bash_history' \
      'HISTSIZE=2000' \
      'HISTFILESIZE=2000' \
      'if [ -n "$IDE_PROJECT_NAME" ]; then PS1="${IDE_PROJECT_NAME}> "; fi' \
      > /etc/sandbox/bashrc

ENV PATH=/usr/local/go/bin:/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin \
    HOME=/home/sandbox \
    GOCACHE=/home/sandbox/.cache/go-build \
    GOPATH=/home/sandbox/go \
    GOMODCACHE=/home/sandbox/go/pkg/mod \
    CARGO_HOME=/home/sandbox/.cargo \
    XDG_CACHE_HOME=/home/sandbox/.cache \
    NPM_CONFIG_CACHE=/home/sandbox/.npm \
    PIP_CACHE_DIR=/home/sandbox/.cache/pip \
    PYTHONDONTWRITEBYTECODE=1

USER sandbox
WORKDIR /workspace
