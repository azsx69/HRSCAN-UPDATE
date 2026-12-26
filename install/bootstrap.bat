@echo off
chcp 65001 >nul
REM ============================================================
REM   bootstrap.bat — ตั้งค่าประจำสาขา (config.ini + .env)
REM ============================================================
REM ค้างหน้าต่างไว้เมื่อถูกคลิกเองจาก Explorer — ดูคำอธิบายใน install.bat
echo %cmdcmdline% | find /i "%~nx0" >nul && set "HOLD=1"
setlocal enabledelayedexpansion
set "ROOT=%~dp0.."
cd /d "%ROOT%"

echo === HRSCAN-UPDATE : ตั้งค่าสาขา ===
echo.

REM -- สำรองของเดิมก่อนทุกครั้ง --
if not exist "backups" mkdir "backups"
REM ใช้ PowerShell เพราะ Windows 11 รุ่นใหม่ไม่มี wmic แล้ว - สำรองไม่ได้ต้องหยุดก่อนเขียนทับ
for /f "delims=" %%t in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "TS=%%t"
if exist "config.ini" copy /Y "config.ini" "backups\config.ini.!TS!" >nul || ( echo  [x] สำรอง config.ini ไม่สำเร็จ - ยังไม่ได้แก้อะไร & pause & exit /b 1 )
if exist ".env" copy /Y ".env" "backups\.env.!TS!" >nul || ( echo  [x] สำรอง .env ไม่สำเร็จ - ยังไม่ได้แก้อะไร & pause & exit /b 1 )

if not exist "config.ini" if exist "config.example.ini" copy /Y "config.example.ini" "config.ini" >nul
if not exist ".env" if exist ".env.example" copy /Y ".env.example" ".env" >nul

REM -- อ่านค่าปัจจุบันมาเป็นค่าตั้งต้นของ prompt --
set "CUR_BRANCH=Store 1"
set "CUR_MACHINE=FP-01"
set "CUR_IP=192.168.88.175"
set "CUR_PORT=4370"
set "CUR_INTERVAL=5"
set "CUR_START=2026-01-01"
set "CUR_SOURCE=device"
set "CUR_DEST=supabase"
set "CUR_ROLE=single"
set "CUR_PRIMARY="
set "CUR_IMPORT=false"
set "CUR_INVENTORY=false"
set "CUR_INVENTORY_INTERVAL=60"
set "CUR_PSQL=C:\ZKBioTime\pgsql\bin\psql.exe"
set "CUR_DB=biotime"
set "CFG_SECTION="
for /f "usebackq tokens=1,* delims==" %%A in ("config.ini") do (
    set "K=%%A"
    set "K=!K: =!"
    set "V=%%B"
    for /f "tokens=* delims= " %%x in ("!V!") do set "V=%%x"
    if "!K:~0,1!"=="[" set "CFG_SECTION=!K!"
    if /i "!K!"=="code" if not defined GOT_BRANCH ( set "CUR_BRANCH=!V!" & set "GOT_BRANCH=1" )
    if /i "!K!"=="machine_code" set "CUR_MACHINE=!V!"
    if /i "!CFG_SECTION!"=="[source]" if /i "!K!"=="type" set "CUR_SOURCE=!V!"
    if /i "!CFG_SECTION!"=="[destination]" if /i "!K!"=="type" set "CUR_DEST=!V!"
    if /i "!CFG_SECTION!"=="[standby]" if /i "!K!"=="role" set "CUR_ROLE=!V!"
    if /i "!CFG_SECTION!"=="[standby]" if /i "!K!"=="primary_host" set "CUR_PRIMARY=!V!"
    if /i "!K!"=="ip" set "CUR_IP=!V!"
    if /i "!K!"=="port" if not defined GOT_PORT ( set "CUR_PORT=!V!" & set "GOT_PORT=1" )
    if /i "!K!"=="psql_path" set "CUR_PSQL=!V!"
    if /i "!K!"=="database" set "CUR_DB=!V!"
    if /i "!CFG_SECTION!"=="[sync]" if /i "!K!"=="interval_minutes" set "CUR_INTERVAL=!V!"
    if /i "!CFG_SECTION!"=="[sync]" if /i "!K!"=="start_date" set "CUR_START=!V!"
    if /i "!CFG_SECTION!"=="[employee_import]" if /i "!K!"=="enabled" set "CUR_IMPORT=!V!"
    if /i "!CFG_SECTION!"=="[device_inventory]" if /i "!K!"=="enabled" set "CUR_INVENTORY=!V!"
    if /i "!CFG_SECTION!"=="[device_inventory]" if /i "!K!"=="interval_minutes" set "CUR_INVENTORY_INTERVAL=!V!"
)

echo --- สาขา ---
set "BRANCH=!CUR_BRANCH!"
set /p "BRANCH=Branch code (ต้องตรงกับที่ระบบ HR ใช้) [!CUR_BRANCH!]: "
set "MACHINE=!CUR_MACHINE!"
set /p "MACHINE=Machine code [!CUR_MACHINE!]: "

echo.
echo --- แหล่งข้อมูลสแกน ---
set "CUR_CHOICE=1"
if /i "!CUR_SOURCE!"=="biotime" set "CUR_CHOICE=2"
echo    1. ต่อเครื่องสแกน ZKTeco ตรง ๆ
echo    2. อ่านจากฐานข้อมูล ZKBioTime ในเครื่องนี้  (สำหรับสาขาที่ลง ZKBioTime ไว้)
set "SRC_CHOICE=!CUR_CHOICE!"
set /p "SRC_CHOICE=เลือก [!CUR_CHOICE!]: "

if "!SRC_CHOICE!"=="2" (
    set "SRC_TYPE=biotime"
    echo.
    set "BIO_PSQL=!CUR_PSQL!"
    set /p "BIO_PSQL=พาธ psql.exe ของ ZKBioTime [!CUR_PSQL!]: "
    set "BIO_DB=!CUR_DB!"
    set /p "BIO_DB=ชื่อฐานข้อมูล [!CUR_DB!]: "
) else (
    set "SRC_TYPE=device"
    echo.
    set "DEV_IP=!CUR_IP!"
    set /p "DEV_IP=IP เครื่องสแกน [!CUR_IP!]: "
    set "DEV_PORT=!CUR_PORT!"
    set /p "DEV_PORT=Port [!CUR_PORT!]: "
)

REM -- ZKBioTime เก็บข้อมูลไว้ในเครื่องหลักเอง เครื่องสำรองอ่านไม่ได้ จึงไม่ถาม --
set "ROLE=single"
set "PRIMARY_HOST=!CUR_PRIMARY!"
if "!SRC_TYPE!"=="device" (
    set "CUR_ROLE_CHOICE=1"
    if /i "!CUR_ROLE!"=="primary" set "CUR_ROLE_CHOICE=2"
    if /i "!CUR_ROLE!"=="backup" set "CUR_ROLE_CHOICE=3"
    echo.
    echo --- บทบาทของเครื่องนี้ ---
    echo    1. เครื่องเดียว
    echo    2. เครื่องหลัก - มีเครื่องสำรองอีกเครื่องในสาขา
    echo    3. เครื่องสำรอง - ทำงานแทนเมื่อติดต่อเครื่องหลักไม่ได้
    set "ROLE_CHOICE=!CUR_ROLE_CHOICE!"
    set /p "ROLE_CHOICE=เลือก [!CUR_ROLE_CHOICE!]: "
    if "!ROLE_CHOICE!"=="2" set "ROLE=primary"
    if "!ROLE_CHOICE!"=="3" (
        set "ROLE=backup"
        set /p "PRIMARY_HOST=IP เครื่องหลัก [!CUR_PRIMARY!]: "
    )
)

echo.
echo --- ปลายทางรายการสแกน ---
set "CUR_DEST_CHOICE=1"
if /i "!CUR_DEST!"=="api" set "CUR_DEST_CHOICE=2"
echo    1. Supabase แล้วระบบ HR ดึงลงเอง
echo    2. API ภายนอก ลงฐาน HR ตรง  (ขอคีย์จากเมนู ตั้งค่า / คีย์ API HR-SCAN)
set "DEST_CHOICE=!CUR_DEST_CHOICE!"
set /p "DEST_CHOICE=เลือก [!CUR_DEST_CHOICE!]: "

set "DEST_TYPE=supabase"
set "API_KEY="
if "!DEST_CHOICE!"=="2" (
    set "DEST_TYPE=api"
    set "API_URL=https://api.jaybononline.com"
    set /p "API_URL=API URL [!API_URL!]: "
    set /p "API_KEY=API key (เว้นว่าง = ไม่เปลี่ยน): "
)

echo.
echo --- Supabase ---
echo   (ใช้กับคิวนำเข้าพนักงาน, inventory และสาขาที่ยังส่งสแกนขึ้น Supabase)
echo   (service key มีสิทธิ์สูงสุด อย่าแชร์ให้ใคร และห้ามใส่ในไฟล์อื่น)
set "SB_URL="
set /p "SB_URL=Supabase URL (เว้นว่าง = ไม่เปลี่ยน): "
set "SB_KEY="
set /p "SB_KEY=Supabase service key (เว้นว่าง = ไม่เปลี่ยน): "

echo.
echo --- การทำงาน ---
set "INTERVAL=!CUR_INTERVAL!"
set /p "INTERVAL=ความถี่ sync เป็นนาที [!CUR_INTERVAL!]: "
set "START_DATE=!CUR_START!"
set /p "START_DATE=เริ่มดึงข้อมูลตั้งแต่วันที่ YYYY-MM-DD [!CUR_START!]: "

echo.
echo --- นำเข้าพนักงานจาก Supabase ไปเครื่องสแกนของสาขานี้ ---
echo   ต้องติดตั้ง SQL migration ใน Supabase ก่อนเปิด
echo   เปิดได้เฉพาะสาขาที่ต่อเครื่องสแกนตรง (ZKBioTime ยึดการเชื่อมต่อไว้ ใช้ร่วมกันไม่ได้)
set "IMPORT_ENABLED=!CUR_IMPORT!"
set /p "IMPORT_ENABLED=เปิดคิวนำเข้าพนักงาน? true/false [!CUR_IMPORT!]: "

echo.
echo --- ตรวจรายชื่อผู้ใช้ที่ถูกเพิ่มหน้าเครื่อง ---
echo   อ่านรายชื่อทั้งเครื่องขึ้น Supabase อย่างเดียว ไม่แก้หรือลบข้อมูลในเครื่อง
set "INVENTORY_ENABLED=!CUR_INVENTORY!"
set "INVENTORY_INTERVAL=!CUR_INVENTORY_INTERVAL!"
if "!SRC_TYPE!"=="biotime" (
    set "INVENTORY_ENABLED=false"
    echo   ปิดอัตโนมัติ เพราะ source = biotime ไม่สามารถต่อเครื่องโดยตรงได้
) else (
    set /p "INVENTORY_ENABLED=เปิด device inventory? true/false [!CUR_INVENTORY!]: "
    set /p "INVENTORY_INTERVAL=อ่านทุกกี่นาที [!CUR_INVENTORY_INTERVAL!]: "
)

node install\patch-config.mjs config.ini ^
    "branch.code=!BRANCH!" "branch.machine_code=!MACHINE!" ^
    "source.type=!SRC_TYPE!" ^
    "destination.type=!DEST_TYPE!" ^
    "standby.role=!ROLE!" "standby.primary_host=!PRIMARY_HOST!" ^
    "sync.interval_minutes=!INTERVAL!" "sync.start_date=!START_DATE!" ^
    "employee_import.enabled=!IMPORT_ENABLED!" ^
    "device_inventory.enabled=!INVENTORY_ENABLED!" "device_inventory.interval_minutes=!INVENTORY_INTERVAL!"
if errorlevel 1 ( echo  [x] เขียน config.ini ไม่สำเร็จ & pause & exit /b 1 )

REM เขียนเฉพาะค่าของแหล่งที่เลือก — ค่าของอีกแหล่งคงไว้เผื่อสลับกลับ
if "!SRC_TYPE!"=="biotime" (
    node install\patch-config.mjs config.ini "biotime.psql_path=!BIO_PSQL!" "biotime.database=!BIO_DB!"
) else (
    node install\patch-config.mjs config.ini "device.ip=!DEV_IP!" "device.port=!DEV_PORT!"
)
if errorlevel 1 ( echo  [x] เขียน config.ini ไม่สำเร็จ & pause & exit /b 1 )

if not "!SB_URL!"=="" node install\patch-config.mjs --env .env "SUPABASE_URL=!SB_URL!"
if not "!SB_KEY!"=="" node install\patch-config.mjs --env .env "SUPABASE_SERVICE_KEY=!SB_KEY!"
if "!DEST_TYPE!"=="api" node install\patch-config.mjs --env .env "HR_API_URL=!API_URL!"
if not "!API_KEY!"=="" node install\patch-config.mjs --env .env "HR_API_KEY=!API_KEY!"

echo.
echo  [OK] บันทึกการตั้งค่าแล้ว (สำรองของเดิมไว้ที่ backups\)
if not "!ROLE!"=="single" echo       บทบาทใหม่มีผลหลังติดตั้ง service ใหม่ - เมนูข้อ 10
echo.

REM -- ทดสอบทันทีตอนที่คนติดตั้งยังอยู่หน้าเครื่อง ดีกว่าไปพบว่าพิมพ์ IP ผิดในอีกสามวัน --
set "DO_TEST=Y"
set /p "DO_TEST=ทดสอบการเชื่อมต่อเลยไหม? (Y/n): "
if /i "!DO_TEST!"=="N" (
    if defined HOLD pause
    exit /b 0
)
call "%~dp0test-connection.bat"
if defined HOLD pause
exit /b 0
