IMAGE ?= local/cleanarr:dev
.PHONY: build test run scan

build:
	docker build --tag $(IMAGE) .

test:
	docker build --target test --progress=plain .

run: build
	docker compose up -d --no-build

scan: build
	trivy image --image-src docker --scanners vuln --severity HIGH,CRITICAL $(IMAGE)

.PHONY: demo
demo: build
	@echo "Local demo: http://127.0.0.1:15055  |  cleanarr / demo  |  Ctrl-C to stop"
	docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
	    --tmpfs /tmp --tmpfs /config:uid=10001,gid=10001 \
	    --mount type=bind,src="$(CURDIR)/tests",dst=/fixtures,readonly \
	    -p 127.0.0.1:15055:8080 $(IMAGE) \
	    gunicorn --config=/app/container_gunicorn.py --pythonpath /fixtures --threads 6 demo:app

.PHONY: scale
scale: build
	docker run --rm --network none --read-only --tmpfs /tmp \
	    --mount type=bind,src="$(CURDIR)/tests",dst=/fixtures,readonly \
	    -e PYTHONPATH=/app $(IMAGE) python /fixtures/scale.py
