# pearl needs python3, gcc and make in every task image. The plugin needs rtk and rg.
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates curl git gcc make nodejs npm python3 ripgrep && rm -rf /var/lib/apt/lists/*
COPY rtk /usr/local/bin/rtk
COPY project/ /app/
COPY history.sh /tmp/history.sh
WORKDIR /app
RUN git config --system user.name Fixture && git config --system user.email fixture@example.com && git init -q -b main && bash /tmp/history.sh && rm /tmp/history.sh
