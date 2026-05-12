@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================================
echo   Neryth Cinematic Landing — Image Installer
echo ============================================================
echo.
echo Bu script Downloads klasorundeki Gemini ile uretilmis 11
echo cinematic image'i landing_page/img/cinematic/ klasorune
echo semantic isimlerle kopyalar.
echo.

set "SRC=%USERPROFILE%\Downloads"
set "DST=%~dp0img\cinematic"

if not exist "%DST%" mkdir "%DST%"

echo Source : %SRC%
echo Target : %DST%
echo.

echo  [01/11] hero          ^<- 6mdf0h6mdf0h6mdf.png
copy /Y "%SRC%\Gemini_Generated_Image_6mdf0h6mdf0h6mdf.png" "%DST%\01-hero.png" >nul

echo  [02/11] manifesto     ^<- rd1azlrd1azlrd1a.png
copy /Y "%SRC%\Gemini_Generated_Image_rd1azlrd1azlrd1a.png" "%DST%\02-manifesto.png" >nul

echo  [03/11] maritime      ^<- y3nhiay3nhiay3nh.png
copy /Y "%SRC%\Gemini_Generated_Image_y3nhiay3nhiay3nh.png" "%DST%\03-maritime.png" >nul

echo  [04/11] aviation      ^<- 87wk587wk587wk58.png
copy /Y "%SRC%\Gemini_Generated_Image_87wk587wk587wk58.png" "%DST%\04-aviation.png" >nul

echo  [05/11] manufacturing ^<- lz1jujlz1jujlz1j.png
copy /Y "%SRC%\Gemini_Generated_Image_lz1jujlz1jujlz1j.png" "%DST%\05-manufacturing.png" >nul

echo  [06/11] energy        ^<- blob06.png
copy /Y "%SRC%\Gemini_Generated_Image_blob06.png" "%DST%\06-energy.png" >nul

echo  [07/11] telecom       ^<- e0rmkxe0rmkxe0rm.png
copy /Y "%SRC%\Gemini_Generated_Image_e0rmkxe0rmkxe0rm.png" "%DST%\07-telecom.png" >nul

echo  [08/11] construction  ^<- hpg02lhpg02lhpg0.png
copy /Y "%SRC%\Gemini_Generated_Image_hpg02lhpg02lhpg0.png" "%DST%\08-construction.png" >nul

echo  [09/11] water         ^<- ypgoc4ypgoc4ypgo.png
copy /Y "%SRC%\Gemini_Generated_Image_ypgoc4ypgoc4ypgo.png" "%DST%\09-water.png" >nul

echo  [10/11] ai-scene      ^<- lmpp1plmpp1plmpp.png
copy /Y "%SRC%\Gemini_Generated_Image_lmpp1plmpp1plmpp.png" "%DST%\10-ai-scene.png" >nul

echo  [11/11] end-frame     ^<- 2bh8h42bh8h42bh8.png
copy /Y "%SRC%\Gemini_Generated_Image_2bh8h42bh8h42bh8.png" "%DST%\11-end-frame.png" >nul

echo.
echo ============================================================
echo  TAMAM! 11 image kopyalandi: %DST%
echo  Simdi landing-cinematic.html'i actiginizda yeni image'lar
echo  yuklenecek.
echo ============================================================
echo.
pause
