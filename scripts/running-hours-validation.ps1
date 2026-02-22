$ErrorActionPreference='Stop'
$base='http://localhost:3001/api/v1'

$login=Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{identifier='admin@demo.com';password='admin123'}|ConvertTo-Json)
$h=@{Authorization="Bearer $($login.data.accessToken)"}

$systems=Invoke-RestMethod -Method Get -Uri "$base/systems" -Headers $h
if(($systems.data|Measure-Object).Count -eq 0){ throw 'No system found' }
$sys=$systems.data[0]

$ts=Get-Date -Format 'yyyyMMddHHmmss'
$partBody=@{
 name="RH Test Part $ts"
 systemId=$sys.id
 maintenanceIntervalDays=30
 warningDaysBefore=7
 runningHoursEnabled=$true
 currentRunningHours=1000
 maintenanceIntervalHours=100
 warningHoursBefore=20
}|ConvertTo-Json
$part=Invoke-RestMethod -Method Post -Uri "$base/parts" -Headers $h -ContentType 'application/json' -Body $partBody
$partId=$part.data.id
$next=[double]$part.data.nextMaintenanceHours
$reading=$next-10

$rh=Invoke-RestMethod -Method Post -Uri "$base/parts/$partId/running-hours" -Headers $h -ContentType 'application/json' -Body (@{reading=$reading;notes='trigger due warning'}|ConvertTo-Json)
Start-Sleep -Seconds 1

$notifs=Invoke-RestMethod -Method Get -Uri "$base/notifications?limit=200" -Headers $h
$rhNotifs=@($notifs.data | Where-Object { $_.type -like 'RUNNING_HOURS*' -and $_.title -like '*RH Test Part*' })

[pscustomobject]@{
 createdPart=$part.success
 partId=$partId
 nextMaintenanceHours=$next
 readingSent=$reading
 runningHoursPostSuccess=$rh.success
 runningHoursNotificationCount=$rhNotifs.Count
 runningHoursNotificationTypes=($rhNotifs | Select-Object -ExpandProperty type -Unique)
}|ConvertTo-Json -Depth 5
