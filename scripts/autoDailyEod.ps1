param(
  [string]$SessionDate = "",
  [switch]$Force,
  [switch]$SkipLiveCheck,
  [string]$CdnUrl = "https://drabyashree-nepse-cdn.shreeksuwal.workers.dev"
)

$ErrorActionPreference = "Continue"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

$LogDir = Join-Path $RepoRoot "qa\logs"
if (-not (Test-Path $LogDir)) {
  New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
}

function Get-NptNow {
  return [DateTime]::UtcNow.AddHours(5).AddMinutes(45)
}

$nptNow = Get-NptNow
$todayIso = $nptNow.ToString("yyyy-MM-dd")
$logPath = Join-Path $LogDir "auto-eod-$todayIso.log"

function Write-AutoLog {
  param([string]$Msg, [string]$Color = "Gray")
  $ts = (Get-NptNow).ToString("yyyy-MM-dd HH:mm:ss")
  $line = "[$ts NPT] $Msg"
  Write-Host $line -ForegroundColor $Color
  Add-Content -Path $logPath -Value $line -Encoding utf8
}

$lockFile = Join-Path $LogDir "auto-eod.lock"
if (Test-Path $lockFile) {
  $lockAgeMin = ((Get-Date) - (Get-Item $lockFile).LastWriteTime).TotalMinutes
  if ($lockAgeMin -lt 25) {
    Write-AutoLog "Another autoDailyEod run is already active (lock age: $([math]::Round($lockAgeMin, 1))m). Exiting." "Yellow"
    exit 0
  }
}
Set-Content -Path $lockFile -Value "$PID|$todayIso" -Encoding utf8

try {
  Write-AutoLog "Starting automated daily EOD check..." "Cyan"

  # 1. Determine target settled trading session in NPT using nepseCalendar.js
  $targetInfoJson = node --input-type=module -e "
    import { formatNptDateIso, isNepseTradingDay, latestTradingSession, getNptMinutesOfDay } from './src/utils/nepseCalendar.js';
    const now = new Date();
    const today = formatNptDateIso(now);
    const nptMins = getNptMinutesOfDay(now);
    const isTrading = isNepseTradingDay(now);
    const settled = (isTrading && nptMins >= (15 * 60 + 25)) ? today : latestTradingSession(now, true);
    console.log(JSON.stringify({ today, nptMins, isTrading, settled }));
  "
  $targetInfo = $targetInfoJson | ConvertFrom-Json
  $targetDate = if ($SessionDate -match '^\d{4}-\d{2}-\d{2}$') { $SessionDate } else { $targetInfo.settled }

  if (-not $targetDate) {
    Write-AutoLog "No settled trading session found yet. Exiting." "Yellow"
    exit 0
  }
  Write-AutoLog "Target settled session: $targetDate (today=$todayIso, isTrading=$($targetInfo.isTrading), nptMins=$($targetInfo.nptMins))" "Cyan"

  # 2. Check if tracked code files have uncommitted edits (ignore untracked scratch/recording files and data/audit files)
  $trackedDirty = @((git diff --name-only) + (git diff --cached --name-only) | Sort-Object -Unique)
  $nonDataDirty = @($trackedDirty | Where-Object {
    $_ -and
    $_ -notmatch '^(proxy/data/|public/data/|src/data/|audit-reports/|qa/logs/)'
  })
  $canAutoGit = ($nonDataDirty.Count -eq 0)
  if (-not $canAutoGit) {
    Write-AutoLog "Detected uncommitted tracked code changes ($($nonDataDirty -join ', ')); skipping git pull/commit to keep working tree safe (local sync + R2 upload will still run)." "Yellow"
  } else {
    Write-AutoLog "Pulling latest origin/main updates..." "Gray"
    # Stash any CRLF-normalized working-tree noise before rebase so Git does not refuse pull
    $stashMsg = "autoeod-crlf-stash-$(Get-Date -Format 'HHmmss')"
    git stash push -u -m $stashMsg 2>$null | Out-Null
    git pull --rebase origin main 2>&1 | Out-String | ForEach-Object { if ($_.Trim()) { Add-Content -Path $logPath -Value $_ -Encoding utf8 } }
    if ($LASTEXITCODE -ne 0) {
      Write-AutoLog "git pull --rebase had a conflict/error; aborting rebase and continuing local sync." "Yellow"
      git rebase --abort 2>$null
      $canAutoGit = $false
    }
    git stash pop 2>$null | Out-Null
  }

  # 3. Check local SQLite & JSON freshness for targetDate
  $statusJson = node --input-type=module -e "
    import fs from 'fs';
    import Database from './proxy/node_modules/better-sqlite3/lib/index.js';
    const target = '$targetDate';
    let matrixOk = false;
    let analyticsOk = false;
    let dbOk = false;
    try {
      const m = JSON.parse(fs.readFileSync('proxy/data/broker_matrix_latest.json', 'utf8'));
      matrixOk = (m.date === target || m.businessDate === target) && Array.isArray(m.matrix) && m.matrix.length > 0;
    } catch {}
    try {
      const a = JSON.parse(fs.readFileSync('public/data/today_static_analytics.json', 'utf8'));
      analyticsOk = a.session_date === target && (a.total_scrips || 0) > 50;
    } catch {}
    try {
      const db = new Database('proxy/data/drabyashree_ledger.db', { readonly: true });
      const sCnt = db.prepare('SELECT COUNT(*) as c FROM daily_stock_summary WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0').get(target)?.c || 0;
      const bCnt = db.prepare('SELECT COUNT(*) as c FROM daily_broker_ledger WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0').get(target)?.c || 0;
      dbOk = sCnt >= 100 && bCnt > 0;
      db.close();
    } catch {}
    console.log(JSON.stringify({ matrixOk, analyticsOk, dbOk, allSynced: matrixOk && analyticsOk && dbOk }));
  "
  $syncStatus = $statusJson | ConvertFrom-Json
  Write-AutoLog "Local state -> matrixOk=$($syncStatus.matrixOk), analyticsOk=$($syncStatus.analyticsOk), dbOk=$($syncStatus.dbOk)" "Gray"

  if (-not $syncStatus.allSynced -or $Force) {
    # If GitHub Actions already synced to R2, try fast R2 restore first when DB is behind
    if (-not $syncStatus.dbOk -and -not $Force) {
      Write-AutoLog "Local SQLite missing $targetDate; checking Cloudflare R2 snapshot first..." "Yellow"
      node --input-type=module -e "
        import fs from 'fs';
        import zlib from 'zlib';
        import { pipeline } from 'stream/promises';
        import { downloadLedgerSnapshotFromR2, isR2Configured } from './proxy/utils/cloudFloorsheetVault.mjs';
        if (isR2Configured()) {
          const gz = 'proxy/data/drabyashree_ledger.db.gz';
          const res = await downloadLedgerSnapshotFromR2(gz, { onlyIfNewer: true });
          if (res?.restored) {
            const tmp = 'proxy/data/drabyashree_ledger.db.r2sync.tmp';
            await pipeline(fs.createReadStream(gz), zlib.createGunzip(), fs.createWriteStream(tmp));
            fs.renameSync(tmp, 'proxy/data/drabyashree_ledger.db');
            const s = fs.statSync(gz);
            fs.writeFileSync('proxy/data/drabyashree_ledger.db.gz.applied', s.size + ':' + Math.trunc(s.mtimeMs || 0), 'utf8');
            console.log('Restored newer SQLite snapshot from R2.');
          }
        }
      " 2>&1 | Out-String | ForEach-Object { if ($_.Trim()) { Write-AutoLog $_.Trim() "Gray" } }
    }

    # Re-check DB after R2 pull; run full syncTodayFloorsheet if still needed
    $dbHasTarget = node --input-type=module -e "
      import Database from './proxy/node_modules/better-sqlite3/lib/index.js';
      try {
        const db = new Database('proxy/data/drabyashree_ledger.db', { readonly: true });
        const sCnt = db.prepare('SELECT COUNT(*) as c FROM daily_stock_summary WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0').get('$targetDate')?.c || 0;
        const bCnt = db.prepare('SELECT COUNT(*) as c FROM daily_broker_ledger WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0').get('$targetDate')?.c || 0;
        db.close();
        console.log((sCnt >= 100 && bCnt > 0) ? 'YES' : 'NO');
      } catch { console.log('NO'); }
    "
    if ($dbHasTarget.Trim() -ne 'YES' -or -not $syncStatus.matrixOk -or -not $syncStatus.analyticsOk -or $Force) {
      Write-AutoLog "Running syncTodayFloorsheet.mjs for $targetDate..." "Cyan"
      node scripts/syncTodayFloorsheet.mjs $targetDate --auto 2>&1 | Tee-Object -FilePath $logPath -Append
      if ($LASTEXITCODE -ne 0) { throw "syncTodayFloorsheet failed ($LASTEXITCODE)" }

      Write-AutoLog "Running regression tests & semantic invariant audit..." "Cyan"
      node --test tests/todayDataSubfiles.test.mjs tests/floorsheetLiveTickAudit.test.mjs 2>&1 | Tee-Object -FilePath $logPath -Append
      if ($LASTEXITCODE -ne 0) { throw "Regression tests failed ($LASTEXITCODE)" }

      npm run audit:semantic 2>&1 | Tee-Object -FilePath $logPath -Append
      if ($LASTEXITCODE -ne 0) { throw "Semantic audit failed ($LASTEXITCODE)" }

      Write-AutoLog "Packing SQLite snapshot & uploading to Cloudflare R2..." "Cyan"
      node scripts/pack_ledger_gz.mjs 2>&1 | Tee-Object -FilePath $logPath -Append
      if ($LASTEXITCODE -ne 0) { throw "pack_ledger_gz failed ($LASTEXITCODE)" }
    }
  } else {
    Write-AutoLog "Session $targetDate is already fully synced locally." "Green"
  }

  # 3b. Ensure daily floorsheet is uploaded to BOTH GitHub Releases vaults (Drabyashree-Nepse-Hub + nepseapp)
  # Uses authenticated `gh` CLI as a zero-config fallback when GITHUB_TOKEN is not set in local .env
  $localGzPath = Join-Path $RepoRoot "proxy\data\daily_floorsheets\floorsheet-$targetDate.json.gz"
  if ((Test-Path $localGzPath) -and (Get-Command gh -ErrorAction SilentlyContinue)) {
    $releaseYear = $targetDate.Substring(0, 4)
    $releaseTag = "floorsheets-$releaseYear"
    $assetName = "floorsheet-$targetDate.json.gz"
    $ghVaultRepos = @("Grand567/Drabyashree-Nepse-Hub", "Grand567/nepseapp")

    foreach ($ghRepo in $ghVaultRepos) {
      try {
        $relJson = gh api "repos/$ghRepo/releases/tags/$releaseTag" 2>$null
        $assetPresent = $false
        if ($LASTEXITCODE -eq 0 -and $relJson) {
          $relObj = $relJson | ConvertFrom-Json
          $assetPresent = @($relObj.assets | Where-Object { $_.name -eq $assetName }).Count -gt 0
        } else {
          Write-AutoLog "Creating GitHub release $releaseTag on $ghRepo..." "Yellow"
          gh release create $releaseTag -R $ghRepo --title "NEPSE Floorsheet Archive ($releaseYear)" --notes "Automated tick-by-tick floorsheet data vault for NEPSE trading sessions in $releaseYear." 2>&1 | Out-Null
        }

        if (-not $assetPresent -or $Force) {
          Write-AutoLog "Uploading $assetName to GitHub Release $ghRepo@$releaseTag..." "Cyan"
          gh release upload $releaseTag $localGzPath --clobber -R $ghRepo 2>&1 | Tee-Object -FilePath $logPath -Append
          if ($LASTEXITCODE -eq 0) {
            Write-AutoLog "Uploaded $assetName to $ghRepo@$releaseTag." "Green"
          } else {
            Write-AutoLog "WARN: Failed to upload $assetName to $ghRepo@$releaseTag (exit $LASTEXITCODE)." "Yellow"
          }
        } else {
          Write-AutoLog "GitHub Release $ghRepo@$releaseTag already contains $assetName." "Gray"
        }
      } catch {
        Write-AutoLog "WARN: GitHub Release sync error for ${ghRepo}: $($_.Exception.Message)" "Yellow"
      }
    }
  }

  # 4. Stage & push ONLY EOD data files if safe and changed
  if ($canAutoGit) {
    $dataPaths = @(
      "proxy/data/broker_matrix_latest.json",
      "proxy/data/daily_floorsheets/archive_index.json",
      "proxy/data/historical_4days_ledger.json",
      "proxy/data/historical_4days_ledger.json.gz",
      "proxy/data/historical_5days_ledger.json",
      "proxy/data/historical_5days_ledger.json.gz",
      "proxy/data/subfiles",
      "proxy/data/today_static_analytics.json",
      "proxy/data/today_static_analytics.json.gz",
      "proxy/data/today_tick_by_tick.json",
      "proxy/data/today_tick_by_tick.json.gz",
      "proxy/data/last_known_market.json",
      "proxy/data/eod_reconciliation_audits.json",
      "public/data",
      "src/data/broker_matrix_latest.json",
      "src/data/broker_matrices_historical.json",
      "src/data/nepse_cumulative_broker_ledger.json",
      "src/data/broker_holdings_alltime.json",
      "src/data/nepse_index_baseline.json"
    )
    $existingDataPaths = @($dataPaths | Where-Object { Test-Path (Join-Path $RepoRoot $_) })
    if ($existingDataPaths.Count -gt 0) {
      git add -- @existingDataPaths
    }
    git diff --cached --quiet
    if ($LASTEXITCODE -ne 0) {
      Write-AutoLog "Committing & pushing synced EOD data ($targetDate)..." "Cyan"
      git commit -m "chore(eod): auto-sync NEPSE session $targetDate"
      git pull --rebase origin main
      git push origin main
      if ($LASTEXITCODE -ne 0) { throw "git push origin main failed" }
      if ((git remote) -contains "hub") {
        git push hub main
      }
      Write-AutoLog "Pushed EOD data for $targetDate to origin/hub." "Green"
    } else {
      Write-AutoLog "No uncommitted EOD data changes to push." "Green"
    }
  }

  # 5. Verify live Cloudflare Worker CDN + Render origin
  if (-not $SkipLiveCheck) {
    Write-AutoLog "Verifying live CDN health ($CdnUrl)..." "Cyan"
    node scripts/liveSessionCheck.mjs --url $CdnUrl 2>&1 | Tee-Object -FilePath $logPath -Append
  }

  Write-AutoLog "Automated daily EOD pipeline completed cleanly." "Green"
} finally {
  Remove-Item $lockFile -Force -ErrorAction SilentlyContinue
}
