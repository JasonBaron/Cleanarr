FROM node:24-alpine AS ui
WORKDIR /ui
COPY frontend/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.14-alpine AS runtime
ENV CONFIG_DIR=/config PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY backend/requirements.txt .
RUN apk upgrade --no-cache && pip install --no-cache-dir --require-hashes --only-binary=:all: -r requirements.txt \
    && pip check && pip uninstall -y pip \
    && addgroup -g 10001 cleanarr && adduser -D -u 10001 -G cleanarr cleanarr \
    && mkdir /config && chown cleanarr:cleanarr /config
COPY backend/*.py ./
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=3)"]
CMD ["gunicorn", "--config=/app/container_gunicorn.py", "--workers=1", "--threads=6", "--timeout=120", "main:app"]

FROM runtime AS test
COPY tests/ ./tests/
RUN python -m unittest discover -s tests -v

FROM runtime AS app
COPY --from=ui /ui/dist/ /app/static/
