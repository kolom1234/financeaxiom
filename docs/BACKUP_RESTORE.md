# DB 백업과 복원

Worker가 매일 03:30(한국 시간, `30 18 * * *` UTC)에 DB의 모든 표를 R2 저장소 `ofp-backups`에 저장한다.
코드는 `apps/worker/src/services/backup.ts`, 복원은 `scripts/db/restore-backup.mjs`.

| 파일 | 만드는 때 | 보관 |
|---|---|---|
| `daily/<UTC 시각>.jsonl.gz` | 매일 | 90일 뒤 자동 삭제 |
| `monthly/<연-월>.jsonl.gz` | 그 달의 첫 백업 | 계속 |

- 저장한 파일을 다시 읽어 표마다 행 수가 맞을 때만 성공으로 기록한다. 36시간 넘게 성공하지 못하면
  장애 알림이 GitHub 이슈를 연다(`/api/health`의 `BACKUP`).
- 저장한 지 30일이 안 된 파일은 지우거나 덮어쓸 수 없다(버킷 잠금).
- 담는 것: `public`, `ofp_archive`의 모든 표. 새 표도 자동으로 들어간다.
- 담지 않는 것: 스키마(`supabase/migrations`에 있음), Worker 비밀키, Supabase 설정과 Auth.
- 백업과 Worker는 같은 Cloudflare 계정에 있다. 계정 자체를 잃으면 백업도 잃는다.

## 저장소 만들기 (처음 한 번)

Worker를 배포하기 전에 만든다. 버킷이 없으면 배포가 실패한다.

```bash
npx wrangler r2 bucket create ofp-backups
npx wrangler r2 bucket lock add ofp-backups keep-30-days "" --retention-days 30
npx wrangler r2 bucket lifecycle add ofp-backups expire-daily daily/ --expire-days 90
```

## 복원

**새 빈 DB에만 복원한다.** 데이터가 있는 DB는 스크립트가 거부한다. 운영 DB에서 일부 행만 되살릴 때도
새 DB에 복원한 뒤 필요한 행만 옮긴다.

1. 파일을 받는다. 목록은 Cloudflare 대시보드의 R2 → `ofp-backups`에 있다.

   ```bash
   npx wrangler r2 object get ofp-backups/monthly/2026-12.jsonl.gz --file backup.jsonl.gz --remote
   ```

2. 내용을 확인한다. 아무것도 쓰지 않고 백업 시각, 마이그레이션 번호, 표별 행 수를 보여준다.

   ```bash
   node scripts/db/restore-backup.mjs backup.jsonl.gz
   ```

3. Supabase에 새 프로젝트를 만들고 스키마를 적용한다. DB의 마이그레이션이 백업과 같아야 한다. 백업 뒤에
   추가된 마이그레이션이 있으면, 추가되기 전 커밋에서 적용하고 복원한 다음 나머지를 적용한다.

   ```bash
   npx supabase link --project-ref <새 프로젝트>
   npx supabase db push --linked
   ```

4. 복원한다. 연결 주소는 대시보드의 Connect → Session pooler 주소 끝에
   `?uselibpqcompat=true&sslmode=require`를 붙인 것이다. 비밀번호가 기록에 남지 않게 입력받는다(PowerShell).

   ```powershell
   $env:RESTORE_DATABASE_URL = Read-Host "새 DB 연결 주소"
   node scripts/db/restore-backup.mjs backup.jsonl.gz --restore
   Remove-Item Env:RESTORE_DATABASE_URL
   ```

   모든 행이 백업과 같은지 확인한 뒤에만 저장한다. 중간에 실패하면 DB는 그대로다.

5. Cloudflare 대시보드의 Hyperdrive 설정에서 연결 대상을 새 DB로 바꾼다. 다음 수집(SEC 10분, 거시지표
   3시간)이 백업 이후의 데이터를 채운다. `https://api.financeaxiom.com/api/health`가 `ok`인지 확인한다.

## 복원 시험

`apps/worker/test/db/backup.db.test.ts`가 CI에서 매번 백업 → 새 DB 복원 → 전체 비교를 한다. 2026-12-30에는
운영 데이터(2,634행)로 같은 과정을 Worker 실행 환경(`wrangler dev`)에서 확인했다. 새 Supabase 프로젝트로
복원해 본 적은 아직 없다.
