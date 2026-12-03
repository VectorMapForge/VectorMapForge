.PHONY: desktop server down clean logs build-tilemaker status config-desktop config-server

# Each mode is the common file plus its mode file; neither file runs on its own (README,
# "Docker Compose Files"). These targets are short for the docker compose commands.
COMMON  := -f docker-compose.common.yml
DESKTOP := $(COMMON) -f docker-compose.desktop.yml
SERVER  := $(COMMON) -f docker-compose.server.yml
# Picks the mirror or upstream for Tilemaker and tileserver-rs and prints the choice
# (docs/dependencies.md), then runs the compose command.
SOURCES := sh scripts/resolve-sources.sh

# 데스크탑 모드: tilemaker 빌드 + 타일 서빙 (개발/빌드용)
desktop:
	$(SOURCES) desktop docker compose $(DESKTOP) up -d

# 서버 모드: 타일 서빙만 (tilemaker 없음, 프로덕션용)
server:
	$(SOURCES) server docker compose $(SERVER) up -d

# 모든 서비스 정지
down:
	docker compose $(DESKTOP) down
	docker compose $(SERVER) down

# 완전 정리 (볼륨 포함: 빌드한 타일, 받은 파일, 스타일이 모두 지워짐)
# 'delete'를 입력해야 지움. 스크립트에서는: make clean CONFIRM=delete
clean:
	@if [ "$(CONFIRM)" != "delete" ]; then \
		printf "This deletes the volumes osm_persistent_data and osm_build_temp: every built tile, download and style, for both modes. Back up first (README, Backup & Restore).\nType 'delete' to go on: "; \
		read answer; \
		if [ "$$answer" != "delete" ]; then echo "Nothing deleted."; exit 1; fi; \
	fi
	docker compose $(DESKTOP) down -v
	docker compose $(SERVER) down -v

# 로그 확인 (데스크탑)
logs:
	docker compose $(DESKTOP) logs -f

# tilemaker 이미지 다시 빌드 (버전을 바꿨거나 로컬 소스로 빌드할 때)
build-tilemaker:
	$(SOURCES) desktop docker compose $(DESKTOP) build tilemaker

# 각 모드가 실제로 쓰는 설정 (두 파일을 합친 결과)
config-desktop:
	$(SOURCES) desktop docker compose $(DESKTOP) config

config-server:
	$(SOURCES) server docker compose $(SERVER) config

# 상태 확인
status:
	@echo "Tilemaker images:"
	@docker images tilemaker:local-* --format "  {{.Repository}}:{{.Tag}}  ({{.CreatedSince}})" 2>/dev/null || echo "  No local tilemaker images"
	@echo ""
	@echo "Containers:"
	@docker ps -a --filter name=vmf- --format "  {{.Names}}  {{.Status}}"
