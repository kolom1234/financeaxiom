# FinanceAxiom — Open Finance Pulse

[English](./README.md) | [한국어](./README.ko.md)

**[FinanceAxiom](https://financeaxiom.com)** 은 `financeaxiom.com`에 배포된 공개 데이터 대시보드입니다. 이 저장소는 그 뒤의 데이터 엔진이자 웹 애플리케이션인 **Open Finance Pulse**를 담고 있으며, 데이터 소스 라이선스 준수와 배포 게이트 검증을 명시적으로 내장한 Cloudflare 기반 아키텍처로 구성됩니다.

<img width="984" height="1284" alt="image" src="https://github.com/user-attachments/assets/44c21eb4-1f08-42e9-aa5c-1c12448b197e" />

## 목차

1. [프로젝트 개요](#1-프로젝트-개요)
2. [핵심 기능](#2-핵심-기능)
3. [시스템 아키텍처](#3-시스템-아키텍처)
4. [저장소 구조](#4-저장소-구조)
5. [API 구성](#5-api-구성)
6. [컴플라이언스 및 보안 통제](#6-컴플라이언스-및-보안-통제)
7. [품질 게이트 및 테스트 전략](#7-품질-게이트-및-테스트-전략)
8. [로컬 개발 가이드](#8-로컬-개발-가이드)
9. [환경 변수 구성](#9-환경-변수-구성)
10. [배포 플레이북](#10-배포-플레이북)
11. [운영 문서 인덱스](#11-운영-문서-인덱스)
12. [현재 제약사항](#12-현재-제약사항)
13. [라이선스](#13-라이선스)

## 1. 프로젝트 개요

**FinanceAxiom** (`financeaxiom.com`)은 공식 경제 통계와 SEC 공시 메타데이터를 보여 주는 공개 대시보드입니다. 계정, 광고, 추적은 없습니다. **Open Finance Pulse**는 이를 구동하는 모노레포로, 다음을 결합합니다.

- Cloudflare Pages에 배포되는 React/Vite 프론트엔드 (`apps/web`)
- 공개 읽기 전용 `/api/*`와 예약 수집을 담당하는 Cloudflare Worker 백엔드 (`apps/worker`)
- 공용 타입/정책 패키지 (`packages/shared`, `packages/policy`)
- Hyperdrive를 통한 Supabase/Postgres 저장소
- `docs/`의 컴플라이언스 산출물과 운영 감사 문서

중점 사항:

- 결정적인 배포 게이트 (`test:release-gate`, `test:oss-notice-gate`)
- 소스 라이선스와 출처 표기를 고려한 데이터 노출
- 공개 읽기 남용 방지 (엣지 캐시, IP별 요청 제한)

## 2. 핵심 기능

- 세 개의 탭으로 구성된 피드: `latest`, `filings`(SEC EDGAR), `macro`(BLS, BEA, EIA, 연준, ECB)
- 날짜를 맞춘 전년 대비 변화율과 스파크라인이 있는 핵심 지표 카드
- 엔티티·시계열·공시 상세 페이지와 API
- 대형주 10개사의 SEC 공시 추적, 거시 지표와 파생 시계열 수집
- API와 문서로 뒷받침되는 법적 고지, 개인정보처리방침, 이용약관

2026년 12월에 제거한 기능(공개 데이터 대시보드로 범위 축소): 계정과 로그인, 알림 규칙과 웹 푸시, GDELT 뉴스 인덱스, 광고 자리와 동의 배너, 조건부 라이선스 소스(Eurostat, OECD, World Bank).

## 3. 시스템 아키텍처

### 3.1 런타임 구성

```mermaid
flowchart LR
  U[End User Browser] --> P[Cloudflare Pages<br/>apps/web]
  P -->|/api/*| W[Cloudflare Worker<br/>apps/worker]

  W --> KV[Cloudflare KV<br/>OFP_KV]
  W --> H[Cloudflare Hyperdrive]
  H --> DB[(Supabase Postgres)]

  W --> RLDO[RateLimiterDO]
  W --> SEC[SecLimiterDO]

  SCH[Worker Cron Scheduler] --> IQ[Queue: ofp-ingest]
  IQ --> W
```

### 3.2 데이터 및 제어 흐름

```mermaid
sequenceDiagram
  participant C as Client
  participant Pages as Pages (web)
  participant Worker as Worker API
  participant Queue as CF Queues
  participant DB as Supabase Postgres

  C->>Pages: Navigate /, /i/:series, /f/:accession, /legal...
  Pages->>Worker: GET /api/feed, /api/indicators/key, /api/legal
  Worker->>DB: Query with allow-only license filters
  DB-->>Worker: Source + license metadata
  Worker-->>Pages: Envelope JSON (data + meta)
  Pages-->>C: UI + attribution

  Note over Worker,Queue: Scheduled ingest jobs (cron)
  Worker->>Queue: INGEST_SEC (every 10 min, one per issuer) / INGEST_MACRO (every 3 h, one per source)
  Queue->>Worker: Queue consumer callback
  Worker->>DB: Upsert content, series, filings (unchanged rows are not rewritten)
```

## 4. 저장소 구조

### 4.1 구조 다이어그램

```mermaid
graph TD
  R[FinanceAxiom / open-finance-pulse]
  R --> A[apps/web]
  R --> B[apps/worker]
  R --> C[packages/shared]
  R --> D[packages/policy]
  R --> E[supabase]
  R --> F[config]
  R --> G[scripts]
  R --> H[docs]

  A --> A1[src]
  A --> A2[e2e]
  A --> A3[public]

  B --> B1[src]
  B --> B2[test]
  B --> B3[wrangler.toml]
```

### 4.2 디렉터리 역할

| 경로 | 역할 |
|---|---|
| `apps/web` | React 앱, 라우팅, e2e 테스트, Pages 정적 자산 |
| `apps/worker` | API 라우터, 수집 작업, 큐 컨슈머, 요청 제한 |
| `packages/shared` | 공용 페이로드 타입과 응답 envelope 헬퍼 |
| `packages/policy` | 라이선스/컴플라이언스 게이트 (FRED 차단, 메타데이터 전용 제한 등) |
| `supabase` | SQL 마이그레이션과 시드 데이터 |
| `config` | 소스, 라이선스, 지표 메타데이터 |
| `scripts` | 배포/컴플라이언스 스크립트와 DB 도구 |
| `docs` | 감사 기록, 법적 고지, 개인정보/약관, 인수인계 및 검증 문서 |

## 5. API 구성

모든 엔드포인트는 공개 읽기 전용입니다.

| 메서드 | 경로 | 용도 |
|---|---|---|
| `GET` | `/api/feed` | `tab`(`latest`, `filings`, `macro`), `query`, `region`별 피드, 커서 페이지네이션 |
| `GET` | `/api/indicators/key` | 핵심 지표 카드와 스파크라인 |
| `GET` | `/api/legal` | 사용 중인 소스, 그 라이선스와 법적 고지 |
| `GET` | `/api/health` | 수집 작업, DB 백업, 장애 점검 시작의 마지막 성공 시각. 기한을 넘긴 작업이 있으면 `data.status`가 `stale` |
| `GET` | `/api/entity/:slug` | 엔티티 관련 피드 항목 (허용 라이선스만), 없으면 404 |
| `GET` | `/api/series/:id` | UUID 또는 코드(예: `US_CPI_YOY`)로 원본/파생 시계열 조회 (허용 라이선스만), `from`/`to` = `YYYY-MM-DD` |
| `GET` | `/api/f/:accession` | SEC 출처 표기가 포함된 공시 메타데이터, 없으면 404 |

상태 코드: `400` 잘못된 입력, `404` 없음, `429` 요청 제한(`retry-after`), `503` 저장소 사용 불가(로그 추적용 `x-request-id`). `/api/feed`는 불투명한 keyset `cursor`(`next_cursor`)를 씁니다. 지표 카드는 `yoy`(날짜를 맞춘 전년 대비 %, 이미 %인 시계열은 `null`)와 `change`/`change_unit`(% 시계열은 `pp`)을 제공합니다. 제거된 계정·알림·푸시·스트림·지역 판별 경로는 `404`를 돌려줍니다.

## 6. 컴플라이언스 및 보안 통제

| 통제 영역 | 구현 |
|---|---|
| 라이선스 노출 정책 | 피드/엔티티/시계열 API는 허용 상태만, 대시보드 항목 유형만 제공 |
| 메타데이터 전용 처리 | 정책 게이트가 발행사 본문/헤드라인/이미지 수집을 차단 |
| 소스별 제한 | FRED 강제 차단, 조건부 라이선스 소스는 수집하지 않음 |
| 출처 표기 | 필요한 곳에 UI가 `license.attribution_text`를 표시 |
| 공개 경로 남용 방지 | 공개 읽기는 엣지 Cache API를 먼저 쓰고, 캐시 미스 때 `RateLimiterDO`로 범위별 요청 제한 |
| SEC 공정 접근 | 선언된 user-agent와 요청 속도 제한 (`SecLimiterDO`) |
| 개인정보 | 계정, 쿠키, 브라우저 저장소, 광고, 분석 도구 없음. 클라이언트 IP는 짧게 유지되는 요청 제한 카운터에만 사용 |
| 데이터 무결성 | 고유 dedupe 키, 항목 재날짜 지정 금지, 바뀌지 않은 행은 다시 쓰지 않음, 날짜를 맞춘 YoY, ECB 공식 개정치 반영과 감사 기록 |
| DB 직접 접근 | 모든 public 테이블에 RLS. 브라우저는 Supabase에 직접 접속하지 않음(모든 읽기는 Worker 경유) |
| OSS 라이선스 준비 | 자동 생성 `THIRD_PARTY_NOTICES.txt`와 모든 의존성의 라이선스 게이트 |

## 7. 품질 게이트 및 테스트 전략

| 명령 | 범위 |
|---|---|
| `npm run typecheck` | 전체 워크스페이스 타입 검사 (Worker 테스트 포함) |
| `npm test` | 단위 + 통합 + 실제 Postgres + 컴플라이언스 + 런타임 테스트 |
| `npm run test:unit` | 정책 + Worker 단위 테스트 |
| `npm run test:integration` | Worker 라우트 통합 테스트 |
| `npm run test:db` | 모든 마이그레이션을 적용한 실제 PostgreSQL(PGlite)에서 API와 수집 검증 |
| `npm run test:compliance` | 컴플라이언스 게이트와 실제 스키마 대상 동작 검증 |
| `npm run test:runtime` | 번들한 Worker를 Workers 런타임에서 실제 DB 드라이버로 실행 |
| `npm run test:e2e` | Playwright 프론트엔드 흐름 |
| `npm run test:site` | 검색엔진이 받는 빌드 결과 검사: 제목, 사이트맵, 404 페이지 (`npm run build` 이후) |
| `npm run test:release-gate` | 컴플라이언스 + 실제 Postgres 테스트와 설정 검사(CSP, DLQ, 시드 내용) + OSS 고지 게이트 |
| `npm run gen:oss-notices` | 배포되는 패키지가 바뀌었을 때 `THIRD_PARTY_NOTICES.txt` 재생성 |

CI(`.github/workflows/ci.yml`)는 모든 PR에서 타입 검사, 린트, 전체 테스트, 빌드, 빌드된 사이트 검사, Workers 번들 dry-run, 릴리스 게이트, Playwright e2e를 실행합니다. 테스트나 개발 서버 실행 전에 `npm run build`를 따로 할 필요는 없습니다(워크스페이스 패키지는 소스에서 바로 해석됨).

## 8. 로컬 개발 가이드

### 8.1 사전 준비

- Node.js 22+
- npm 10+
- Cloudflare Wrangler CLI (`npx wrangler ...`)
- Supabase 로컬 스택 (전체 로컬 DB 흐름이 필요할 때)

### 8.2 초기 설정

```bash
npm install
npm run typecheck
npm run build
```

### 8.3 서비스 실행

```bash
# Worker (local)
npm run -w apps/worker dev

# Web (local)
npm run -w apps/web dev -- --host 127.0.0.1 --port 4173
```

### 8.4 데이터베이스 자산

- 마이그레이션: `supabase/migrations/` (순서대로 적용, 모두 멱등)
- 참조 데이터(라이선스, 소스, 엔티티): `supabase/seed.sql` — 모든 환경에 안전
- 로컬 개발 전용 샘플 콘텐츠: `supabase/sample_data.sql` (로컬 Supabase 스택이 로드, 운영에는 적용 금지)
- 도우미 명령 (Supabase CLI가 프로젝트에 연결되어 있어야 함):
  - `npm run db:migrate` (`supabase db push`)
  - `npm run db:seed` (`supabase db push --include-seed`)

## 9. 환경 변수 구성

### 9.1 Web (`apps/web/.env.local.example`)

| 변수 | 설명 |
|---|---|
| `VITE_API_BASE_URL` | API 기본 주소 재지정 |

### 9.2 Worker (`apps/worker/.dev.vars.example`)

| 변수 | 설명 |
|---|---|
| `DATABASE_URL` | Postgres 연결 문자열 (로컬용, 운영은 Hyperdrive) |
| `SEC_USER_AGENT` | SEC 접근 정책용 user-agent |
| `BLS_API_KEY` / `BEA_API_KEY` / `EIA_API_KEY` | 상위 API 키. BLS는 키 없이도 되지만 하루 25회로 제한되어 재시도나 적체로 소진될 수 있고, 무료 등록 키는 하루 500회. BEA는 키가 없으면 수집을 건너뜀 |
| `GITHUB_WATCH_TOKEN` | 운영 전용: 10분마다 장애 점검을 시작하는 GitHub 토큰 (`docs/HANDOFF.md`의 Alerting) |
| `ALLOWED_ORIGINS` | CORS 허용 목록 |
| `ALLOW_MEMORY_READ_FALLBACK` | 로컬 전용: DB가 없을 때 내장 샘플 데이터를 제공 |

보안 참고: 실제 비밀 값은 절대 커밋하지 마세요. `.gitignore`가 `.env*`, `.dev.vars*`, `.wrangler/`, 키/인증서 패턴을 막습니다.

## 10. 배포 플레이북

순서: DB 마이그레이션 → Worker → Pages (웹 앱은 현재 Worker가 제공하는 피드 탭을 요청함).

### 10.1 데이터베이스

```bash
npx supabase db push --dry-run   # 적용 대기 중인 마이그레이션만 나열
npm run db:migrate
```

### 10.2 Worker (Cloudflare Workers)

```bash
npx wrangler deploy --config apps/worker/wrangler.toml
```

`wrangler deploy`는 대시보드 변수를 `wrangler.toml`의 `[vars]`로 덮어쓰고, 시크릿은 유지합니다(`npx wrangler secret list --config apps/worker/wrangler.toml`). `api.financeaxiom.com` 라우트는 대시보드에서 관리합니다.

### 10.3 Web (Cloudflare Pages)

```bash
npm run -w apps/web build
npx wrangler pages deploy apps/web/dist --project-name open-finance-pulse --branch main
```

### 10.4 배포 후 검증

```bash
npm run test:release-gate
```

권장 운영 스모크 체크:

- `https://financeaxiom.com`
- `https://api.financeaxiom.com/api/feed?tab=latest`
- `https://api.financeaxiom.com/api/indicators/key`
- `https://api.financeaxiom.com/api/legal`
- `https://api.financeaxiom.com/api/health`

## 11. 운영 문서 인덱스

| 문서 | 용도 |
|---|---|
| `SPEC.md` | 최초 제품 및 컴플라이언스 명세 (2026년 12월 범위 축소 이전 기준) |
| `docs/HANDOFF.md` | 운영 인수인계와 이어서 작업하기 위한 안내 |
| `docs/REMEDIATION_2026-11-05.md` | 전체 프로젝트 검토 결과, 수정 내역, 검증 근거 |
| `docs/LEGAL_AUDIT_2026-02-20.md` | 법무/컴플라이언스 감사 기록과 조치 현황 |
| `docs/OSS_NOTICES_PROCESS.md` | OSS 고지 생성과 배포 절차 |
| `docs/LEGAL_NOTICES.md` | 데이터 소스 법적 참고 자료 |
| `docs/PRIVACY.md`, `docs/TERMS.md` | 공개 정책 문서 |

## 12. 현재 제약사항

- 사용자 데이터 테이블(`alert_rules`, `push_subscriptions`, `notification_events`)은 스키마에 남아 있지만 비어 있습니다. 폐기된 항목 유형(`gdelt_link`, `analysis`)의 행은 2026년 12월에 삭제했으며, API는 이 유형을 제공하지 않습니다.
- `/sw.js`는 브라우저에 남은 예전 푸시 서비스 워커를 스스로 해제하는 파일입니다. 한동안 계속 제공해야 합니다.
- 일부 문서는 날짜가 박힌 스냅샷입니다. 외부에 보고하기 전에는 항상 최신 배포 상태를 확인하세요.

## 13. 라이선스

Apache License 2.0 (`LICENSE`)를 따릅니다.
