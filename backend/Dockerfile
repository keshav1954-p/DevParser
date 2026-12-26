FROM node:26.5.0-bookworm-slim AS tools
WORKDIR /tools
COPY package*.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit

FROM python:3.14-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PMD_HOME=/opt/pmd-bin-7.17.0
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip openjdk-17-jre-headless libstdc++6 libatomic1 \
 && curl -fsSL --retry 3 https://github.com/pmd/pmd/releases/download/pmd_releases%2F7.17.0/pmd-dist-7.17.0-bin.zip -o /tmp/pmd.zip \
 && echo "440f6855769c1a651cebd735133cba188df077881af31bd923766b869482bebd  /tmp/pmd.zip" | sha256sum -c - \
 && unzip -q /tmp/pmd.zip -d /opt && rm /tmp/pmd.zip && rm -rf /var/lib/apt/lists/*
COPY --from=tools /usr/local/bin/node /usr/local/bin/node
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd -m --uid 10001 devparser
COPY --from=tools /tools/node_modules ./node_modules
COPY app/*.py app/*.cjs ./app/
USER 10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "from urllib.request import urlopen; urlopen('http://127.0.0.1:8000/api/v1/health',timeout=3)"
CMD ["python","-m","uvicorn","app.main:app","--host","0.0.0.0","--port","8000","--no-access-log"]
