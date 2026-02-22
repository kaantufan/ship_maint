$ErrorActionPreference='Stop'
$base='http://localhost:3001/api/v1'
$report=[ordered]@{}

function Step($name, [scriptblock]$action) {
    try {
        $result = & $action
        $report[$name] = [ordered]@{ status='PASS'; data=$result }
    } catch {
        $report[$name] = [ordered]@{ status='FAIL'; error=$_.Exception.Message }
    }
}

function Login([string]$identifier, [string]$password, [string]$userAgent='ScenarioClient/1.0') {
    $headers = @{ 'User-Agent' = $userAgent }
    $body = @{ identifier=$identifier; password=$password } | ConvertTo-Json
    return Invoke-RestMethod -Method Post -Uri "$base/auth/login" -Headers $headers -ContentType 'application/json' -Body $body
}

$script:adminPassword = $null
Step 'resolve_admin_password' {
    $candidates = @('admin123', 'newpass123')
    foreach ($pwd in $candidates) {
        try {
            $tryLogin = Login 'admin@demo.com' $pwd 'ScenarioProbe/1.0'
            if ($tryLogin.success) {
                $script:adminPassword = $pwd
                return [ordered]@{ passwordResolved=$true; activePassword=$pwd }
            }
        } catch { }
    }
    throw 'Could not resolve admin password from known test candidates'
}

function GetUserJson([string]$email) {
    Push-Location "$PSScriptRoot\..\backend"
    $json = node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{const u=await p.user.findFirst({where:{email:process.argv[1]},select:{id:true,email:true,username:true,emailVerificationToken:true,passwordResetToken:true,emailVerified:true,companyId:true}});console.log(JSON.stringify(u||{}));process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});" $email
    Pop-Location
    return ($json | ConvertFrom-Json)
}

function SetAdminUsername([string]$email, [string]$username) {
    Push-Location "$PSScriptRoot\..\backend"
    node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{await p.user.updateMany({where:{email:process.argv[1]},data:{username:process.argv[2]}});process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});" $email $username | Out-Null
    Pop-Location
}

Step 'health' {
    Invoke-RestMethod -Method Get -Uri 'http://localhost:3001/api/health'
}

# Ensure admin has username so username-login scenario is deterministic
Step 'prepare_admin_username' {
    SetAdminUsername 'admin@demo.com' 'demo.admin'
    GetUserJson 'admin@demo.com'
}

$script:adminLogin = $null
$script:adminHeaders = $null
Step 'login_email_success' {
    $script:adminLogin = Login 'admin@demo.com' $script:adminPassword 'ScenarioDevice-A/1.0'
    $script:adminHeaders = @{ Authorization = "Bearer $($script:adminLogin.data.accessToken)" }
    [ordered]@{ success=$script:adminLogin.success; user=$script:adminLogin.data.user.email; role=$script:adminLogin.data.user.role }
}

Step 'login_username_success' {
    $uLogin = Login 'demo.admin' $script:adminPassword 'ScenarioDevice-B/1.0'
    [ordered]@{ success=$uLogin.success; user=$uLogin.data.user.email; username=$uLogin.data.user.username }
}

Step 'login_invalid_rejected' {
    try {
        $null = Login 'admin@demo.com' 'wrong-password' 'ScenarioBad/1.0'
        throw 'Expected invalid login to fail but it succeeded'
    } catch {
        if ($_.Exception.Message -match '401|Invalid credentials|Login failed|The remote server returned an error') {
            return @{ rejected=$true }
        }
        throw
    }
}

Step 'auth_me' {
    Invoke-RestMethod -Method Get -Uri "$base/auth/me" -Headers $script:adminHeaders
}

$script:refreshToken = $null
Step 'refresh_token' {
    $script:refreshToken = $script:adminLogin.data.refreshToken
    $resp = Invoke-RestMethod -Method Post -Uri "$base/auth/refresh" -ContentType 'application/json' -Body (@{ refreshToken=$script:refreshToken } | ConvertTo-Json)
    [ordered]@{ success=$resp.success; hasAccessToken=([string]::IsNullOrWhiteSpace($resp.data.accessToken) -eq $false) }
}

$testEmail = "full.scenario.$((Get-Date).ToString('yyyyMMddHHmmss'))@example.com"
$script:testUserId = $null
Step 'create_personnel' {
    $fac = Invoke-RestMethod -Method Get -Uri "$base/facilities" -Headers $script:adminHeaders
    $body = @{
        name = 'Full Scenario User'
        email = $testEmail
        facilityIds = @($fac.data[0].id)
        partIds = @()
    } | ConvertTo-Json -Depth 5
    $resp = Invoke-RestMethod -Method Post -Uri "$base/personnel" -Headers $script:adminHeaders -ContentType 'application/json' -Body $body
    $script:testUserId = $resp.data.id
    [ordered]@{ success=$resp.success; id=$resp.data.id; email=$resp.data.email; username=$resp.data.username }
}

Step 'verify_email_flow' {
    $u = GetUserJson $testEmail
    if (-not $u.emailVerificationToken) { throw 'No emailVerificationToken found for test user' }
    $resp = Invoke-RestMethod -Method Post -Uri "$base/auth/verify-email" -ContentType 'application/json' -Body (@{ token=$u.emailVerificationToken } | ConvertTo-Json)
    $u2 = GetUserJson $testEmail
    [ordered]@{ success=$resp.success; emailVerified=$u2.emailVerified }
}

$newResetPassword = 'newpass123'
Step 'forgot_reset_password_flow' {
    $fp = Invoke-RestMethod -Method Post -Uri "$base/auth/forgot-password" -ContentType 'application/json' -Body (@{ email='admin@demo.com' } | ConvertTo-Json)
    $u = GetUserJson 'admin@demo.com'
    if (-not $u.passwordResetToken) { throw 'No passwordResetToken found for admin user' }
    $rp = Invoke-RestMethod -Method Post -Uri "$base/auth/reset-password" -ContentType 'application/json' -Body (@{ token=$u.passwordResetToken; newPassword=$newResetPassword } | ConvertTo-Json)
    $relogin = Login 'admin@demo.com' $newResetPassword 'ScenarioAfterReset/1.0'
    $script:adminLogin = $relogin
    $script:adminHeaders = @{ Authorization = "Bearer $($script:adminLogin.data.accessToken)" }
    [ordered]@{ forgot=$fp.success; reset=$rp.success; relogin=$relogin.success }
}

Step 'devices_list' {
    $resp = Invoke-RestMethod -Method Get -Uri "$base/devices" -Headers $script:adminHeaders
    [ordered]@{ success=$resp.success; count=($resp.data | Measure-Object).Count }
}

Step 'devices_delete_confirm' {
    $list = Invoke-RestMethod -Method Get -Uri "$base/devices" -Headers $script:adminHeaders
    if (($list.data | Measure-Object).Count -eq 0) { throw 'No device session found' }
    $target = $list.data[0]
    $req = Invoke-RestMethod -Method Delete -Uri "$base/devices/$($target.id)" -Headers $script:adminHeaders

    Push-Location "$PSScriptRoot\..\backend"
    $token = node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{const d=await p.deviceSession.findFirst({where:{id:process.argv[1]},select:{deleteConfirmToken:true}});console.log(d?.deleteConfirmToken||'');process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});" $target.id
    Pop-Location

    $token = "$token".Trim()
    if (-not $token) { throw 'No delete confirmation token found' }

    $confirm = Invoke-RestMethod -Method Post -Uri "$base/devices/confirm-delete" -ContentType 'application/json' -Body (@{ token=$token } | ConvertTo-Json)
    [ordered]@{ request=$req.success; confirm=$confirm.success; deviceId=$target.id }
}

Step 'maintenance_create_review' {
    $parts = Invoke-RestMethod -Method Get -Uri "$base/parts" -Headers $script:adminHeaders
    $p = $parts.data[0]
    $mBody = @{
        partId = $p.id
        performedDate = (Get-Date).ToString('yyyy-MM-dd')
        workDescription = 'Full scenario maintenance record'
        notes = 'Created in full scenario test'
    } | ConvertTo-Json
    $created = Invoke-RestMethod -Method Post -Uri "$base/maintenance" -Headers $script:adminHeaders -ContentType 'application/json' -Body $mBody
    $review = Invoke-RestMethod -Method Patch -Uri "$base/maintenance/$($created.data.id)/review" -Headers $script:adminHeaders -ContentType 'application/json' -Body (@{ status='APPROVED'; reviewComment='ok' } | ConvertTo-Json)
    [ordered]@{ created=$created.success; initialStatus=$created.data.status; reviewed=$review.success; finalStatus=$review.data.status }
}

Step 'running_hours_due_overdue' {
    $systems = Invoke-RestMethod -Method Get -Uri "$base/systems" -Headers $script:adminHeaders
    $sys = $systems.data[0]
    $ts = (Get-Date).ToString('yyyyMMddHHmmss')
    $partBody = @{
        name = "Full RH $ts"
        systemId = $sys.id
        maintenanceIntervalDays = 30
        warningDaysBefore = 7
        runningHoursEnabled = $true
        currentRunningHours = 500
        maintenanceIntervalHours = 100
        warningHoursBefore = 20
    } | ConvertTo-Json
    $part = Invoke-RestMethod -Method Post -Uri "$base/parts" -Headers $script:adminHeaders -ContentType 'application/json' -Body $partBody
    $partId = $part.data.id
    $next = [double]$part.data.nextMaintenanceHours

    $dueReading = $next - 10
    $ovdReading = $next + 5

    $null = Invoke-RestMethod -Method Post -Uri "$base/parts/$partId/running-hours" -Headers $script:adminHeaders -ContentType 'application/json' -Body (@{ reading=$dueReading; notes='due trigger' } | ConvertTo-Json)
    $null = Invoke-RestMethod -Method Post -Uri "$base/parts/$partId/running-hours" -Headers $script:adminHeaders -ContentType 'application/json' -Body (@{ reading=$ovdReading; notes='overdue trigger' } | ConvertTo-Json)

    Start-Sleep -Seconds 1
    $notifs = Invoke-RestMethod -Method Get -Uri "$base/notifications?limit=200" -Headers $script:adminHeaders
    $due = @($notifs.data | Where-Object { $_.type -eq 'RUNNING_HOURS_DUE' -and $_.title -like "*Full RH*" }).Count
    $ovd = @($notifs.data | Where-Object { $_.type -eq 'RUNNING_HOURS_OVERDUE' -and $_.title -like "*Full RH*" }).Count
    [ordered]@{ dueNotifications=$due; overdueNotifications=$ovd; partId=$partId }
}

Step 'notifications_read_and_readall' {
    $list = Invoke-RestMethod -Method Get -Uri "$base/notifications?limit=50" -Headers $script:adminHeaders
    if (($list.data | Measure-Object).Count -eq 0) { throw 'No notifications available to mark as read' }
    $firstId = $list.data[0].id
    $readOne = Invoke-RestMethod -Method Patch -Uri "$base/notifications/$firstId/read" -Headers $script:adminHeaders
    $readAll = Invoke-RestMethod -Method Patch -Uri "$base/notifications/read-all" -Headers $script:adminHeaders
    $countAfter = Invoke-RestMethod -Method Get -Uri "$base/notifications/unread-count" -Headers $script:adminHeaders
    [ordered]@{ readOne=$readOne.success; readAll=$readAll.success; unreadAfter=$countAfter.data.count }
}

Step 'fleet_dashboard_endpoints' {
    $fleet = Invoke-RestMethod -Method Get -Uri "$base/fleet/overview" -Headers $script:adminHeaders
    $dash = Invoke-RestMethod -Method Get -Uri "$base/dashboard/stats" -Headers $script:adminHeaders
    [ordered]@{ fleet=$fleet.success; dashboard=$dash.success }
}

Step 'logout_and_logout_all' {
    $logout = Invoke-RestMethod -Method Post -Uri "$base/auth/logout" -ContentType 'application/json' -Body (@{ refreshToken=$script:adminLogin.data.refreshToken } | ConvertTo-Json)
    $relogin = Login 'admin@demo.com' $newResetPassword 'ScenarioFinal/1.0'
    $logoutAll = Invoke-RestMethod -Method Post -Uri "$base/auth/logout-all" -Headers @{ Authorization = "Bearer $($relogin.data.accessToken)" }
    [ordered]@{ logout=$logout.success; logoutAll=$logoutAll.success }
}

Step 'backend_tests' {
    Push-Location "$PSScriptRoot\..\backend"
    $out = & npm run test 2>&1
    $exit = $LASTEXITCODE
    Pop-Location
    [ordered]@{ exitCode=$exit; tail=($out | Select-Object -Last 10) }
}

Step 'frontend_up' {
    $r = Invoke-WebRequest -Uri 'http://localhost:5174' -UseBasicParsing
    [ordered]@{ statusCode=$r.StatusCode }
}

$report | ConvertTo-Json -Depth 10
