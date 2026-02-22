$ErrorActionPreference='Stop'
$base='http://localhost:3001/api/v1'
$report=[ordered]@{}

function Login([string]$identifier,[string]$password,[string]$ua='RetestClient/1.0') {
    $headers=@{'User-Agent'=$ua}
    $body=@{identifier=$identifier;password=$password}|ConvertTo-Json
    Invoke-RestMethod -Method Post -Uri "$base/auth/login" -Headers $headers -ContentType 'application/json' -Body $body
}

function Step($name,[scriptblock]$block){
    try { $report[$name]=[ordered]@{status='PASS';data=(& $block)} }
    catch { $report[$name]=[ordered]@{status='FAIL';error=$_.Exception.Message} }
}

function GetDeviceDeleteToken([string]$deviceId){
    Push-Location "$PSScriptRoot\..\backend"
    $token = node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{const d=await p.deviceSession.findFirst({where:{id:process.argv[1]},select:{deleteConfirmToken:true}});console.log(d?.deleteConfirmToken||'');process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});" $deviceId
    Pop-Location
    "$token".Trim()
}

function GetPasswordResetToken([string]$email){
    Push-Location "$PSScriptRoot\..\backend"
    $token = node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{const u=await p.user.findFirst({where:{email:process.argv[1]},select:{passwordResetToken:true}});console.log(u?.passwordResetToken||'');process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});" $email
    Pop-Location
    "$token".Trim()
}

$script:email='admin@test.com'
$script:password='admin123'
$script:tokenHeaders=$null
$script:refreshToken=$null

Step 'login_test_admin' {
    $l=Login $script:email $script:password 'RetestDevice-A/1.0'
    $script:tokenHeaders=@{Authorization="Bearer $($l.data.accessToken)"}
    $script:refreshToken=$l.data.refreshToken
    @{ success=$l.success; user=$l.data.user.email }
}

Step 'devices_create_and_list' {
    $null=Login $script:email $script:password 'RetestDevice-B/1.0'
    Start-Sleep -Seconds 1
    $list=Invoke-RestMethod -Method Get -Uri "$base/devices" -Headers $script:tokenHeaders
    @{ success=$list.success; count=($list.data|Measure-Object).Count }
}

Step 'devices_delete_confirm' {
    $list=Invoke-RestMethod -Method Get -Uri "$base/devices" -Headers $script:tokenHeaders
    if(($list.data|Measure-Object).Count -eq 0){ throw 'No devices found' }
    $target=$list.data[0]
    $req=Invoke-RestMethod -Method Delete -Uri "$base/devices/$($target.id)" -Headers $script:tokenHeaders
    $token=GetDeviceDeleteToken $target.id
    if(-not $token){ throw 'No deleteConfirmToken generated' }
    $confirm=Invoke-RestMethod -Method Post -Uri "$base/devices/confirm-delete" -ContentType 'application/json' -Body (@{token=$token}|ConvertTo-Json)
    @{ requested=$req.success; confirmed=$confirm.success; deviceId=$target.id }
}

$script:newPassword='retest123'
Step 'forgot_reset_password' {
    $fp=Invoke-RestMethod -Method Post -Uri "$base/auth/forgot-password" -ContentType 'application/json' -Body (@{email=$script:email}|ConvertTo-Json)
    $rt=GetPasswordResetToken $script:email
    if(-not $rt){ throw 'No passwordResetToken generated' }
    $rp=Invoke-RestMethod -Method Post -Uri "$base/auth/reset-password" -ContentType 'application/json' -Body (@{token=$rt;newPassword=$script:newPassword}|ConvertTo-Json)
    $re=Login $script:email $script:newPassword 'RetestAfterReset/1.0'
    $script:tokenHeaders=@{Authorization="Bearer $($re.data.accessToken)"}
    $script:refreshToken=$re.data.refreshToken
    @{ forgot=$fp.success; reset=$rp.success; relogin=$re.success }
}

Step 'logout_and_logout_all' {
    $logout=Invoke-RestMethod -Method Post -Uri "$base/auth/logout" -ContentType 'application/json' -Body (@{refreshToken=$script:refreshToken}|ConvertTo-Json)
    $l=Login $script:email $script:newPassword 'RetestLogoutAll/1.0'
    $all=Invoke-RestMethod -Method Post -Uri "$base/auth/logout-all" -Headers @{Authorization="Bearer $($l.data.accessToken)"}
    @{ logout=$logout.success; logoutAll=$all.success }
}

$report | ConvertTo-Json -Depth 8
