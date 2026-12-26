ARG BASE
FROM ${BASE}
ARG EXTRA=""
ENV container=docker
RUN if command -v apt-get >/dev/null; then \
      apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends systemd systemd-sysv dbus $EXTRA \
      && rm -rf /var/lib/apt/lists/*; \
    else \
      dnf install -y systemd $EXTRA && dnf clean all; \
    fi
# It clears the binfmt entries of the Docker host, such as its emulation of other architectures
RUN systemctl mask systemd-binfmt.service
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
