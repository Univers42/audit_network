# Packet Gateway — Docker-only orchestration.
# Host requirements: docker + make. Nothing else, on any platform.
#
#   make            build the image (unit tests run inside) and serve the site
#   make dev        live-reload dev server on :4321 (Ctrl-C to stop)
#   make test       run the unit tests in a throwaway container
#   make dist       export the plain static site into ./dist (no server)
#   make re         full teardown, then rebuild and serve

COMPOSE := docker compose
URL     := http://localhost:8090
DEV_URL := http://localhost:4321

all: up

build: ## production image — a failing unit test fails this build
	$(COMPOSE) build web

up: build ## serve the site in the background
	$(COMPOSE) up -d web
	@printf '\naudit console ready ▸ %s\n' '$(URL)'

dev: ## hot-reload dev server (foreground)
	@printf 'dev console ▸ %s\n' '$(DEV_URL)'
	$(COMPOSE) up dev

test: ## unit tests against the live source tree
	$(COMPOSE) run --rm test

dist: ## static files only, for deploying anywhere
	docker build --target dist --output dist .

logs: ## follow the web server logs
	$(COMPOSE) logs -f web

down: ## stop and remove containers + network (all profiles)
	$(COMPOSE) --profile tools down --remove-orphans

clean: down ## down + drop the exported dist/
	rm -rf dist

fclean: ## clean + remove built images and volumes too
	$(COMPOSE) --profile tools down --rmi local --volumes --remove-orphans
	rm -rf dist

re: fclean all

.PHONY: all build up dev test dist logs down clean fclean re
