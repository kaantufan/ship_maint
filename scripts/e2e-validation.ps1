$ErrorActionPreference='Stop'
$base='http://localhost:3001/api/v1'
$report=[ordered]@{}

# 1) Login
$loginBody=@{identifier='admin@demo.com';password='admin123'} | ConvertTo-Json
$login=Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body $loginBody
$token=$login.data.accessToken
$headers=@{Authorization="Bearer $token"}
$report.login=[ordered]@{success=$login.success;user=$login.data.user.email;role=$login.data.user.role;companyId=$login.data.user.companyId}

# 2) Reference data
$fac=Invoke-RestMethod -Method Get -Uri "$base/facilities" -Headers $headers
$parts=Invoke-RestMethod -Method Get -Uri "$base/parts" -Headers $headers
$notificationsBefore=Invoke-RestMethod -Method Get -Uri "$base/notifications?limit=100" -Headers $headers
$report.reference=[ordered]@{facilities=($fac.data | Measure-Object).Count;parts=($parts.data | Measure-Object).Count;notificationsBefore=$notificationsBefore.unreadCount}

if(($fac.data | Measure-Object).Count -eq 0){ throw 'No facilities found for test' }
if(($parts.data | Measure-Object).Count -eq 0){ throw 'No parts found for test' }

# 3) Create test personnel
$ts=Get-Date -Format 'yyyyMMddHHmmss'
$personBody=@{
  name='Test Personnel '+$ts
  email="test.personel.$ts@example.com"
  facilityIds=@($fac.data[0].id)
  partIds=@()
} | ConvertTo-Json -Depth 5
$person=Invoke-RestMethod -Method Post -Uri "$base/personnel" -Headers $headers -ContentType 'application/json' -Body $personBody
$report.personnel=[ordered]@{created=$person.success;id=$person.data.id;email=$person.data.email;username=$person.data.username;emailVerified=$person.data.emailVerified}

# 4) Create maintenance record
$part=$parts.data | Select-Object -First 1
$mBody=@{
  partId=$part.id
  performedDate=(Get-Date).ToString('yyyy-MM-dd')
  workDescription='Automated E2E maintenance test record'
  notes='Created during automated test run'
} | ConvertTo-Json
$maintenance=Invoke-RestMethod -Method Post -Uri "$base/maintenance" -Headers $headers -ContentType 'application/json' -Body $mBody
$mid=$maintenance.data.id
$report.maintenanceCreate=[ordered]@{created=$maintenance.success;id=$mid;status=$maintenance.data.status;partId=$part.id;partName=$part.name}

# 5) Approve maintenance record
$reviewBody=@{status='APPROVED';reviewComment='Approved during E2E test'} | ConvertTo-Json
$review=Invoke-RestMethod -Method Patch -Uri "$base/maintenance/$mid/review" -Headers $headers -ContentType 'application/json' -Body $reviewBody
$report.maintenanceReview=[ordered]@{reviewed=$review.success;status=$review.data.status;approvedBy=$review.data.approvedById}

# 6) Trigger running-hours due warning if supported
$hoursPart=$parts.data | Where-Object { $_.runningHoursEnabled -eq $true -and $_.nextMaintenanceHours -ne $null } | Select-Object -First 1
if($null -ne $hoursPart){
  $warn=[int]($hoursPart.warningHoursBefore); if($warn -le 0){$warn=50}
  $next=[double]$hoursPart.nextMaintenanceHours
  $current=[double]$hoursPart.currentRunningHours
  $target=$next-([math]::Max(1,($warn-1)))
  if($target -lt $current){ $target=$current }
  $rhBody=@{reading=[math]::Round($target,2);notes='Automated warning trigger'} | ConvertTo-Json
  $rh=Invoke-RestMethod -Method Post -Uri "$base/parts/$($hoursPart.id)/running-hours" -Headers $headers -ContentType 'application/json' -Body $rhBody

  Start-Sleep -Seconds 1
  $notificationsAfter=Invoke-RestMethod -Method Get -Uri "$base/notifications?limit=100" -Headers $headers
  $hoursNotifs=@($notificationsAfter.data | Where-Object { $_.type -like 'RUNNING_HOURS*' })
  $report.runningHours=[ordered]@{result=($(if($rh.success){'TRIGGERED'}else{'FAILED'}));partId=$hoursPart.id;partName=$hoursPart.name;reading=[math]::Round($target,2);runningHoursNotifications=$hoursNotifs.Count}
} else {
  $report.runningHours=[ordered]@{result='SKIPPED';reason='No running-hours-enabled part found'}
}

# 7) Dashboard/Fleet checks
$fleet=Invoke-RestMethod -Method Get -Uri "$base/fleet/overview" -Headers $headers
$dashboard=Invoke-RestMethod -Method Get -Uri "$base/dashboard/stats" -Headers $headers
$report.uiData=[ordered]@{fleetSuccess=$fleet.success;dashboardSuccess=$dashboard.success}

# 8) Final notifications
$finalNotifs=Invoke-RestMethod -Method Get -Uri "$base/notifications?limit=100" -Headers $headers
$report.notifications=[ordered]@{unreadCount=$finalNotifs.unreadCount;total=($finalNotifs.data | Measure-Object).Count}

# 9) automated tests
Push-Location "$PSScriptRoot\..\backend"
$testOutput = & npm run test 2>&1
$testExit = $LASTEXITCODE
Pop-Location
$report.automatedTests=[ordered]@{exitCode=$testExit;sampleOutput=($testOutput | Select-Object -Last 20)}

$report | ConvertTo-Json -Depth 8
