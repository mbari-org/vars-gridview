# GridView web server: docker build -t vars-gridview . && docker run -p 8000:8000 vars-gridview

FROM node:24-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
# Writes the built app to /app/src/vars_gridview/server/static
RUN npm run build

FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.12.13 /uv /usr/local/bin/uv
# OpenCV needs these shared libraries even when no window is opened.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pyproject.toml README.md LICENSE ./
COPY src/ src/
COPY --from=web /app/src/vars_gridview/server/static src/vars_gridview/server/static
RUN uv pip install --system --no-cache .

RUN useradd --system --create-home --uid 10001 gridview \
    && mkdir /data && chown gridview /data
USER gridview
ENV GRIDVIEW_SECURE_COOKIES=1 GRIDVIEW_DB_PATH=/data/gridview.db
# Users' saved queries and preferences; mount a volume to keep them.
VOLUME /data
EXPOSE 8000
CMD ["vars-gridview-server", "--host", "0.0.0.0", "--port", "8000"]
