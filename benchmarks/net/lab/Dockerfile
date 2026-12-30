# The machine in which ./rend blood run net_bench.main measures. Built from tools/, which holds bootstrap.
FROM ubuntu:26.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
        ca-certificates curl git clang lld make pkg-config xz-utils iproute2 ethtool tcpdump openssl libssl-dev >/dev/null \
    && rm -rf /var/lib/apt/lists/*
# Blood's quic says that ngtcp2 1.16 is enough, which is what Ubuntu has, but it calls functions that came later.
# This is the version it was tested with.
RUN mkdir /ngtcp2 && cd /ngtcp2 \
    && curl -sSLo n.tar.xz https://github.com/ngtcp2/ngtcp2/releases/download/v1.25.0/ngtcp2-1.25.0.tar.xz \
    && echo "2a34d2484ba17847a5d11965704e9dd0fac4c6d8efc75ffe1ec7de66d8c6b6fb  n.tar.xz" | sha256sum -c - \
    && tar xf n.tar.xz --strip-components=1 && CC=clang CXX=clang++ ./configure --quiet --enable-lib-only --with-openssl \
    && make -s -j8 install >/dev/null && ldconfig && rm -rf /ngtcp2
COPY bootstrap /rend/tools/bootstrap
RUN /rend/tools/bootstrap && ln -s /rend/.rend/toolchain/blood /usr/local/bin/blood
# For players outside the container, whose way leads through its addresses.
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends iptables >/dev/null && rm -rf /var/lib/apt/lists/*
