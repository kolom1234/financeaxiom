# 배포 런북 — PR #1 (2026-12)

순서: **백업 → DB 마이그레이션 → PR 머지 → Pages 수동 배포·확인 → Worker 수동 배포 → 스모크 체크**.

## 전제

- **Supabase**: 운영 프로젝트 `mxqjokqvmprlmbnlwfcb`, Free 플랜이라 예약 백업과 PITR이 없음.
  - 운영 DB 이력에 `0001`~`0004`가 기록돼 있음.
  - `supabase db push --dry-run`에는 `0005`~`0007`만 나옴.
  - preflight 02의 `ord` 1, 22, 31이 모두 0.
- **Cloudflare**: Pages `open-finance-pulse`와 Worker `open-finance-pulse-worker` 모두 Git 연결이 없어 수동 배포함. Pages 운영 브랜치는 `main`.

이 런북의 DB 단계는 실제로 실행해 검증했습니다.

- **검증 환경**: 로컬 PostgreSQL 16, Supabase와 같은 권한 구조(`postgres`는 superuser가 아님), Supabase CLI 2.122.1.
- **검증한 순서**: 백업 → 새 DB 복원 테스트 → `db push` → 사후 검증 → 전체 롤백 → 이력 복구.
- **확인 결과**:
  - preflight 예측값과 실제 보관 행 수가 모두 일치했음.
  - 롤백 후 행 수와 public 스키마 정의가 백업 시점과 같았음.
  - `db push`는 파일 단위로 원자적으로 적용됨. 파일 하나가 실패하면 그 파일의 변경이 모두 롤백되고, 이력에도 기록되지 않으며, 다음 파일은 실행되지 않음.

## DB 단계를 한 번에: `scripts/db/deploy-db.mjs`

Windows(PowerShell, Git Bash), macOS, Linux에서 똑같이 동작합니다. 필요한 것은 **Node와 Docker Desktop**뿐이고, pg 도구는 모두 `postgres` 공식 이미지 안에서 실행됩니다. 아래 1·2·7단계의 수동 명령을 그대로 자동화한 것입니다.

```bash
node scripts/db/deploy-db.mjs backup      # 1단계 (읽기 전용)
npx supabase db push --dry-run            # 0005, 0006, 0007만
npx supabase db push                      # 2단계 (운영 변경)
node scripts/db/deploy-db.mjs verify      # 2단계 사후 검증 (읽기 전용)
```

**스크립트 동작**
- **접속 문자열:** `DB_URL` 환경변수에서 읽고, 없으면 숨김 입력으로 받습니다. Docker에는 변수 이름으로만 넘겨 명령줄에 비밀번호가 드러나지 않습니다.
- **백업 폴더:** `~/ofp-backups/<시각>`(Windows는 `C:\Users\<이름>\ofp-backups\…`)에 생성됩니다.
- **`backup`:** preflight 저장, 행 수 저장, pg_dump, sha256 기록, 임시 컨테이너 복원 테스트, 행 수 비교까지 하고 `summary_backup.txt`를 남깁니다. 이미 0005가 적용된 DB, 0001~0004 미적용, preflight `ord` 1·22 ≠ 0, Transaction pooler(6543) 주소에서는 멈춥니다.
- **`verify`:** 보관 행 수를 백업 시점 예측과 대조하고, 사후 조건과 이력을 확인한 뒤 `summary_verify.txt`를 남깁니다.
- **`rollback`:** 최후 수단입니다. `ROLLBACK`을 입력해야 진행되고, sha256으로 백업을 확인한 뒤 predrop과 복원을 한 트랜잭션으로 실행하고 행 수를 비교합니다. 그다음 `npx supabase migration repair --status reverted 0005 0006 0007`을 실행하라고 안내합니다.

**검증 방법:** 이 세 명령은 가짜 운영 DB를 상대로 실제와 같은 방식으로 실행해 확인했습니다. 가짜 운영 DB는 PostgreSQL 17 컨테이너에 Supabase와 같은 권한 구조(`postgres`는 superuser가 아님)와 CLI 이력 `0001`~`0004`를 갖춘 것입니다. 도구 컨테이너는 Docker 네트워크로 연결했습니다.

## 0. 준비 (운영 변경 없음)

```bash
git fetch origin && git checkout claude/serene-knuth-81fh4g && git pull && npm ci
npx supabase --version        # 검증 버전 2.122.1
npx wrangler whoami
```

- **Docker 실행**: `supabase db dump`는 Docker 안에서 pg_dump를 실행합니다(Docker 없이 실행하면 `DockerRunError`). 아래 `pgx`도 Docker를 씁니다.
- **서버 버전**: SQL Editor에서 `select version();`으로 확인합니다. pg_dump는 서버보다 같거나 높은 메이저 버전이어야 하며, 아래 명령은 `postgres:17` 이미지 기준입니다. 서버가 15나 17이면 그대로 쓰면 됩니다.
- **연결 문자열**: 대시보드 Connect에서 **Session pooler**(포트 5432) URI를 씁니다. Transaction pooler(6543)는 pg_dump에 쓰지 않습니다. 셸 기록에 비밀번호가 남지 않도록 다음처럼 입력합니다.

```bash
read -rs DB_URL && export DB_URL
BK="$HOME/ofp-backups/$(date +%Y%m%d-%H%M)"; mkdir -p -m 700 "$BK"
# 저장소 루트에서 정의: postgres:17 컨테이너에서 명령 실행 (/bk = 백업 폴더, /sql = 저장소 supabase/)
pgx() { docker run --rm -i -e DB_URL -e PGOPTIONS -v "$BK:/bk" -v "$PWD/supabase:/sql:ro" -w /bk postgres:17 sh -c "$1"; }
```

로컬에 psql/pg_dump 17 이상이 있으면 `pgx` 없이 같은 명령을 그대로 실행해도 됩니다.

`PGOPTIONS`는 읽기 전용 트랜잭션을 강제하는 안전장치입니다. 풀러가 이 옵션을 거부해 접속 오류가 나면 `PGOPTIONS` 없이 실행해도 됩니다. preflight, ops SQL, pg_dump는 모두 조회만 합니다.

**롤백 대비 현재 상태 기록**:

```bash
npx wrangler deployments list --config apps/worker/wrangler.toml > "$BK/worker_deployments_before.txt"
npx wrangler pages deployment list --project-name open-finance-pulse --environment production > "$BK/pages_deployments_before.txt"
npx wrangler queues list
npx wrangler secret list --config apps/worker/wrangler.toml
```

**workers.dev / Preview URLs**: `wrangler.toml`에 `workers_dev = false`, `preview_urls = false`를 명시했습니다.

- 설정이 없으면 `wrangler deploy`가 두 주소를 모두 켭니다(wrangler 4.65 소스로 확인).
- 켜 두면 존 보호 규칙을 우회하는 입구가 생기고, 이전 버전 코드에도 접근할 수 있게 됩니다.
- 배포하면 두 주소가 꺼집니다. 외부 모니터 등이 `*.workers.dev` 주소를 쓰고 있다면 먼저 `api.financeaxiom.com`으로 바꿔야 합니다.
- `api.financeaxiom.com` 라우트와 커스텀 도메인은 설정에 `routes`가 없으면 건드리지 않습니다. 크론과 큐 consumer는 그대로 배포됩니다.

## 1. 백업 (운영은 읽기만)

```bash
export PGOPTIONS='-c default_transaction_read_only=on'
pgx 'psql "$DB_URL" -X -tA -F"|" -f /sql/preflight/02_impact_0005_0007.sql > preflight02_before.txt'
pgx 'psql "$DB_URL" -X -tA -F"|" -f /sql/preflight/01_applied_migrations.sql > preflight01_before.txt'
pgx 'psql "$DB_URL" -X -tA -F, -f /sql/ops/row_counts.sql > counts_before.csv'
pgx 'pg_dump "$DB_URL" --format=custom --schema=public --file pre_0005_public.dump'
pgx 'sha256sum pre_0005_public.dump > pre_0005_public.dump.sha256 && pg_restore --list pre_0005_public.dump | grep -c "TABLE DATA public"'   # 14
pgx "pg_restore --list pre_0005_public.dump | grep -v -E ' SCHEMA - public | SCHEMA public ' > restore_public.list"
unset PGOPTIONS
```

Supabase 공식 전체 백업(권장)은 아래 세 명령으로 받습니다. 비밀번호를 물으면 DB 비밀번호를 입력합니다.

```bash
npx supabase db dump --linked -f "$BK/roles.sql" --role-only
npx supabase db dump --linked -f "$BK/schema.sql"
npx supabase db dump --linked -f "$BK/data.sql" --use-copy --data-only
```

### 백업 범위

`db dump --dry-run`이 출력하는 pg_dump 스크립트로 확인했습니다.

**`pre_0005_public.dump`** — 이번 변경을 되돌리는 데 쓰는 백업
- **포함**: `public` 스키마 전체. 테이블 14개의 정의와 데이터, 인덱스, 제약 조건, RLS 활성화, 정책 32개, 권한.
- **제외**: `auth`, `storage`, `extensions`, `supabase_migrations`(마이그레이션 이력).

**`schema.sql`** (CLI)
- **포함**: 사용자 스키마의 정의.
- **제외**: 플랫폼이 관리하는 스키마. `auth`, `storage`, `extensions`, `realtime`, `vault`, `supabase_migrations`, `cron`, `graphql`, `net` 등.

**`data.sql`** (CLI)
- **포함**: 모든 스키마의 데이터. **`auth` 데이터(이메일, 비밀번호 해시)**와 `storage` 메타데이터도 들어갑니다.
- **제외**: `supabase_migrations`, `extensions`, `realtime`, `vault`, `auth.schema_migrations`, `storage.migrations`. Storage의 파일 본문도 빠집니다(이 프로젝트는 Storage를 쓰지 않음).

**`roles.sql`** (CLI)
- **포함**: 사용자가 만든 롤(비밀번호는 제외).
- **제외**: Supabase 기본 롤.

**어느 백업에도 없는 것**: 대시보드 설정(Auth 공급자, SMTP, 레이트리밋), API 키, Vault 시크릿.

0005~0007은 `public`만 바꾸고, 그 밖에는 `ofp_archive` 스키마 생성, `pg_trgm` 설치, 이력 기록만 합니다. `auth`는 참조만 하므로 **이번 변경의 복구에는 `pre_0005_public.dump`면 충분**합니다.

백업 파일은 사용자 데이터를 담고 있으며 `data.sql`에는 인증 정보까지 들어 있습니다. 저장소 밖 권한 700 폴더에 두고, 보관 기간이 지나면 삭제하세요.

### 복구 가능 여부 확인 (임시 컨테이너, 운영 무관)

```bash
docker run -d --name ofp-restore-test -e POSTGRES_PASSWORD=restore-test postgres:17
# TCP로 확인: 초기화 중 임시 서버는 소켓으로만 떠 있으므로 최종 서버가 뜰 때까지 기다림
until docker exec ofp-restore-test pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do sleep 1; done
docker cp "$BK/pre_0005_public.dump" ofp-restore-test:/tmp/ && docker cp "$BK/restore_public.list" ofp-restore-test:/tmp/
docker exec -i ofp-restore-test psql -U postgres -X -q -v ON_ERROR_STOP=1 < supabase/ops/restore_test_bootstrap.sql
docker exec ofp-restore-test pg_restore -U postgres -d postgres --single-transaction --exit-on-error --use-list /tmp/restore_public.list /tmp/pre_0005_public.dump
docker exec -i ofp-restore-test psql -U postgres -X -tA -F, < supabase/ops/row_counts.sql > "$BK/counts_restoretest.csv"
diff "$BK/counts_before.csv" "$BK/counts_restoretest.csv" && echo "RESTORE TEST OK"
docker rm -f ofp-restore-test
```

**통과 기준**:
- `TABLE DATA public`이 14개.
- `diff` 결과가 비어 있음(`RESTORE TEST OK`).
- sha256 값이 기록됨.

`restore_test_bootstrap.sql`은 Supabase DB에서는 실행이 거부되도록 막아 두었습니다.

## 2. DB 마이그레이션 (운영 변경, 승인 후)

```bash
npx supabase db push --dry-run     # 0005, 0006, 0007만
npx supabase db push
```

실패하면 그 파일만 롤백된 상태로 멈춥니다. 출력을 그대로 공유하세요. 원인을 고친 뒤 다시 `db push`하면 됩니다(마이그레이션은 다시 실행해도 결과가 같음).

**사후 검증** (읽기 전용):

```bash
export PGOPTIONS='-c default_transaction_read_only=on'
pgx 'psql "$DB_URL" -X -tA -F"|" -f /sql/ops/verify_after_0007.sql > verify_after.txt'
pgx 'psql "$DB_URL" -X -tA -F"|" -f /sql/preflight/01_applied_migrations.sql > preflight01_after.txt'
unset PGOPTIONS
awk -F'|' 'NR==FNR{p[$1]=$4; next} {e=($1=="check")?0:(($1=="21+23")?p["21"]+p["23"]:p[$1]); printf "%-6s %-45s got=%-5s expected=%-5s %s\n",$1,$2,$3,e,($3==e?"OK":"MISMATCH")}' "$BK/preflight02_before.txt" "$BK/verify_after.txt"
```

**통과 기준**:
- 모든 행이 `OK`.
- `preflight01_after.txt`에서
  - 1행 이력이 `0001`~`0007`.
  - 8행이 `26 / 32`.
  - 10·11·14·15행이 `YES - present`.

이 시점부터 Worker 배포 전까지 이전 Worker가 계속 동작해도 됩니다(호환성 검증 완료).

## 3. PR 머지 (승인 후)

- **방법**: draft를 해제하고 **merge commit**으로 머지합니다. CI로 검증한 커밋을 그대로 보존하기 위해서입니다. `main`에 보호 규칙은 없습니다.
- **머지 후 확인**: `git checkout main && git pull` 후 `git diff <PR 헤드 SHA> --stat`이 비어 있어야 합니다. 비어 있다면 main의 코드가 검증한 커밋과 같다는 뜻입니다.

## 4. Pages 수동 배포 (승인 후)

`apps/web/.env.production.local`에 아래 값을 넣습니다. `.gitignore` 대상이라 커밋되지 않습니다.

```
VITE_SUPABASE_URL=https://mxqjokqvmprlmbnlwfcb.supabase.co
VITE_SUPABASE_ANON_KEY=<publishable 키: Project Settings → API Keys>
VITE_API_BASE_URL=https://api.financeaxiom.com
VITE_AUTH_DIRECT_FALLBACK=0
VITE_TOKEN_DEBUG_TOOLS=0
```

```bash
npm run -w apps/web build
grep -l 'https://api.financeaxiom.com' apps/web/dist/assets/*.js                          # 1개 이상
grep -lE '127\.0\.0\.1:(8787|54321)|localhost:(8787|54321)' apps/web/dist/assets/*.js || echo "no local endpoints"
ls apps/web/dist/_headers apps/web/dist/sw.js
npx wrangler pages deploy apps/web/dist --project-name open-finance-pulse --branch main \
  --commit-hash "$(git rev-parse HEAD)" --commit-message "PR #1 deploy"
```

**확인** (Worker는 아직 이전 버전):
- `curl -sI https://financeaxiom.com | grep -i content-security-policy`의 결과에 `script-src 'self'`가 있어야 합니다.
- 브라우저에서 강력 새로고침 후 다음을 확인합니다.
  - 홈의 Key Indicators가 표시됨.
  - 날짜가 `YYYY-MM-DD` 형식.
  - 콘솔 오류 없음.
- `CMP_SMOKE_URL=https://financeaxiom.com npm run test:cmp-deploy`

**롤백**: 대시보드 Pages → Deployments에서 직전 production 배포를 선택해 Rollback합니다. 직전 배포는 0단계 기록에 있습니다.

## 5. Worker 수동 배포 (승인 후)

DLQ가 없을 때만 생성합니다. wrangler는 producer·consumer 큐의 존재만 확인하고 DLQ는 확인하지 않습니다(소스로 확인). 따라서 먼저 만들어 둬야 합니다.

```bash
npx wrangler queues create ofp-ingest-dlq
npx wrangler queues create ofp-push-dlq
```

**시크릿**: `wrangler secret put`은 현재 배포된 코드(이전 Worker)로 새 버전을 **즉시 배포**합니다(소스로 확인). 이전 코드는 이 값들을 쓰지 않으므로 영향이 없습니다.

```bash
# PUSH_DATA_ENC_KEY: secret list에 없을 때만. 있으면 절대 덮어쓰지 말 것(저장된 구독을 못 풀게 됨).
openssl rand -base64 32 | npx wrangler secret put PUSH_DATA_ENC_KEY --config apps/worker/wrangler.toml
npm run gen:vapid-keys            # 출력값을 안전한 곳(비밀번호 관리자)에 보관
npx wrangler secret put VAPID_PUBLIC_KEY --config apps/worker/wrangler.toml
npx wrangler secret put VAPID_PRIVATE_KEY --config apps/worker/wrangler.toml
npx wrangler secret put VAPID_SUBJECT --config apps/worker/wrangler.toml   # mailto:… 또는 https://…
```

**배포**:

```bash
npx wrangler deploy --dry-run --config apps/worker/wrangler.toml
npx wrangler deploy --config apps/worker/wrangler.toml
```

**예상 출력**:
- 크론 4개(`*/2`, `*/5`, `0 */3`, `17 4 * * *`).
- `ofp-ingest`, `ofp-push` consumer.
- 쓰지 않는 vars(`GDELT_MODE`, `ADS_PROVIDER`, `CMP_PROVIDER`) 삭제.
- workers.dev와 Preview URL이 켜져 있었다면 꺼짐(0단계 참고).

**롤백**: `npx wrangler rollback <0단계에 기록한 version-id> --config apps/worker/wrangler.toml`. 그 사이 바뀐 시크릿 목록을 보여주고 확인을 받습니다. 이전 Worker는 마이그레이션된 DB에서도 동작하므로 DB는 그대로 둡니다.

## 6. 스모크 체크 (운영 변경 없음)

```bash
curl -s https://api.financeaxiom.com/api/indicators/key | jq '.data.cards[] | {series_code, period, yoy, change, change_unit}'
curl -s -o /dev/null -w '%{http_code}\n' https://api.financeaxiom.com/api/series/NOPE          # 404
curl -s https://api.financeaxiom.com/api/push/config                                              # enabled: true
curl -s 'https://api.financeaxiom.com/api/feed?tab=breaking' | jq '.data.items | length'
curl -sI -H 'Origin: https://evil.example' 'https://api.financeaxiom.com/api/feed' | grep -i access-control-allow-origin || echo "no ACAO (OK)"
# x-request-id is only set on 5xx responses (log correlation), so it is not checked here.
npx wrangler tail open-finance-pulse-worker --format pretty
```

**`/api/indicators/key` 기준**:
- `period`가 `YYYY-MM-DD` 형식.
- `US_GDP_QOQ` 없음.
- 샘플 값(EU HICP YoY 2.3)이 없음.

**`wrangler tail` 기준**:
- 2~5분 안에 SEC/GDELT의 `ingest_completed`가 찍힘.
- 다음 UTC 3시간 경계(00, 03, 06… 시)의 매크로 실행에서 `derived_series_method_changed`(US_CPI_YOY 등)가 한 번 찍힘.

**DB 확인** (읽기 전용, 첫 SEC 실행 이후): `verify_after_0007.sql`의 check 행이 계속 0이어야 합니다.

**DLQ**: 대시보드 Queues에서 `ofp-ingest-dlq`와 `ofp-push-dlq`에 메시지가 쌓이지 않는지 확인합니다.

## 7. 롤백 요약

**Pages 문제**: 대시보드에서 롤백합니다. DB와 Worker는 그대로 둡니다.

**Worker 문제**: `wrangler rollback`. DB는 그대로 둡니다.

**일부 행 복원**: `ofp_archive`의 해당 테이블에서 행을 다시 insert합니다. 보관 테이블은 현재 테이블과 컬럼이 같습니다.

**DB 전체 되돌리기 (최후 수단)**
- 먼저 Worker를 이전 버전으로 롤백합니다.
- 배포 이후 새로 쌓인 데이터는 사라집니다.

```bash
pgx 'pg_restore --clean --if-exists --use-list restore_public.list -f restore_public.sql pre_0005_public.dump'
pgx 'psql "$DB_URL" -X --single-transaction -v ON_ERROR_STOP=1 -f /sql/ops/rollback_predrop_0005.sql -f restore_public.sql'
npx supabase migration repair --status reverted 0005 0006 0007
```

**검증된 결과**:
- 행 수와 public 스키마 정의가 백업 시점과 같아짐.
- `db push --dry-run`이 다시 `0005`~`0007`을 표시.

**남는 것**: `ofp_archive` 스키마와 `pg_trgm`. 둘 다 무해합니다. 다시 적용할 계획이면 `ofp_archive`를 먼저 따로 보관하거나 지우세요. 그대로 두면 보관 행이 중복으로 쌓입니다.

`--clean` 없이 그냥 복원하면 0005가 만든 `series_observation_revisions`의 외래키 때문에 실패합니다. 그래서 `rollback_predrop_0005.sql`을 같은 트랜잭션에서 먼저 실행합니다.
