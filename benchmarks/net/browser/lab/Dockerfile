# The machine of benchmarks/net/lab with what Chromium and Firefox need to start. The browsers themselves are mounted.
# The last five let Firefox draw with WebGL and make its window small.
ARG LAB
FROM ${LAB}
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
        iptables fonts-liberation libnss3 libatk-bridge2.0-0t64 libcups2t64 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 \
        libgbm1 libpango-1.0-0 libcairo2 libasound2t64 libgtk-3-0t64 libxt6t64 libx11-xcb1 \
        libegl1 libgl1 libpci3 xvfb jwm >/dev/null \
    && rm -rf /var/lib/apt/lists/*
