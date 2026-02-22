$files = Get-ChildItem -Path "src" -Include "*.tsx","*.css" -Recurse
$configFile = "tailwind.config.js"

Write-Host "Processing dark hex replacements (navy -> graphite)..."

# Process all TSX and CSS files
$allFiles = @($files) + @(Get-Item $configFile)
foreach ($f in $allFiles) {
    $c = Get-Content $f.FullName -Raw
    $o = $c

    # Dark bg hex replacements (navy-blue -> graphite gray)
    $c = $c -replace '#0A0A0F', '#111113'
    $c = $c -replace '#0e0e18', '#161618'
    $c = $c -replace '#13131f', '#1c1c1e'
    $c = $c -replace '#16162a', '#222224'
    $c = $c -replace '#1a1a2e', '#262628'
    $c = $c -replace '#1e1e30', '#2c2c2e'
    $c = $c -replace '#2a2a40', '#3a3a3c'
    $c = $c -replace '#20203a', '#303032'
    $c = $c -replace '#0e0e1a', '#161618'
    $c = $c -replace '#0A0A12', '#111113'
    $c = $c -replace '#12121F', '#1a1a1c'

    # Dark text placeholder hex replacements
    $c = $c -replace '#6a6a8a', '#8e8e93'
    $c = $c -replace '#5a5a7a', '#7c7c82'
    $c = $c -replace '#4a4a6a', '#636366'
    $c = $c -replace '#2a2a3d', '#3a3a3c'
    $c = $c -replace '#3d3d55', '#4a4a4c'

    # Accent color: warm gold -> racing yellow
    # In tailwind config and CSS, replace the gold RGB values
    # 212 168 67 -> 255 214 0 (racing yellow #FFD600)
    # Various accent shades

    if ($c -ne $o) {
        Set-Content -Path $f.FullName -Value $c -NoNewline
        Write-Host "  Updated: $($f.Name)"
    }
}
Write-Host "Dark hex replacement done."
