@echo off
setlocal EnableExtensions
rem ===========================================================================
rem  Backup database KasirKu (dijalankan Task Scheduler, mis. tiap hari 23:00)
rem
rem  PENGATURAN: ubah nilai di bawah, atau isi lewat Environment Variable Windows
rem  dengan nama yang sama (environment variable lebih diutamakan).
rem ===========================================================================

rem Folder backup utama. Bawaan: folder "Backup Database" di sebelah folder kasirku-backend.
if not defined KASIRKU_BACKUP_DIR set "KASIRKU_BACKUP_DIR=%~dp0..\..\Backup Database"

rem Folder salinan KEDUA, sebaiknya di disk/perangkat lain supaya backup tidak ikut hilang
rem kalau disk utama rusak. Contoh: E:\KasirKu-Backup  atau  C:\Users\NAMA\Google Drive\KasirKu
rem Kosongkan untuk menonaktifkan.
if not defined KASIRKU_BACKUP_MIRROR set "KASIRKU_BACKUP_MIRROR="

rem Nama database dan lama penyimpanan (hari)
if not defined KASIRKU_DB set "KASIRKU_DB=kasirku"
if not defined KASIRKU_KEEP_DAYS set "KASIRKU_KEEP_DAYS=7"
if not defined KASIRKU_MIRROR_KEEP_DAYS set "KASIRKU_MIRROR_KEEP_DAYS=30"

rem ---------------------------------------------------------------------------
set "LOG=%KASIRKU_BACKUP_DIR%\backup.log"
if not exist "%KASIRKU_BACKUP_DIR%" mkdir "%KASIRKU_BACKUP_DIR%"

rem Cap waktu lewat PowerShell (wmic sudah dihapus di Windows 11 versi baru)
for /f "usebackq delims=" %%a in (`powershell -NoProfile -Command "Get-Date -Format 'yyyy-MM-dd_HH-mm'"`) do set "STAMP=%%a"
if not defined STAMP (
  echo [GAGAL] Tidak bisa membaca tanggal dari PowerShell.>> "%LOG%"
  exit /b 1
)

rem Cari mongodump: folder instalasi MongoDB Tools/Server, lalu PATH
set "MONGODUMP="
for /d %%d in ("C:\Program Files\MongoDB\Tools\*") do if exist "%%d\bin\mongodump.exe" set "MONGODUMP=%%d\bin\mongodump.exe"
if not defined MONGODUMP for /d %%d in ("C:\Program Files\MongoDB\Server\*") do if exist "%%d\bin\mongodump.exe" set "MONGODUMP=%%d\bin\mongodump.exe"
if not defined MONGODUMP for /f "delims=" %%p in ('where mongodump 2^>nul') do if not defined MONGODUMP set "MONGODUMP=%%p"
if not defined MONGODUMP (
  echo [%STAMP%] [GAGAL] mongodump tidak ditemukan. Pasang MongoDB Database Tools.>> "%LOG%"
  echo mongodump tidak ditemukan.
  exit /b 1
)

set "FOLDER=%KASIRKU_BACKUP_DIR%\backup-%STAMP%"
"%MONGODUMP%" --db %KASIRKU_DB% --out "%FOLDER%" --quiet
if errorlevel 1 (
  echo [%STAMP%] [GAGAL] mongodump error. Apakah MongoDB sedang berjalan?>> "%LOG%"
  if exist "%FOLDER%" rmdir /s /q "%FOLDER%"
  echo Backup GAGAL.
  exit /b 1
)
echo [%STAMP%] [OK] %FOLDER%>> "%LOG%"
echo Backup selesai: %FOLDER%

rem Salinan kedua
if defined KASIRKU_BACKUP_MIRROR (
  if exist "%KASIRKU_BACKUP_MIRROR%\" (
    robocopy "%FOLDER%" "%KASIRKU_BACKUP_MIRROR%\backup-%STAMP%" /E /NFL /NDL /NJH /NJS /NP >nul
    if errorlevel 8 (
      echo [%STAMP%] [GAGAL] salin ke %KASIRKU_BACKUP_MIRROR%>> "%LOG%"
    ) else (
      echo [%STAMP%] [OK] salinan kedua: %KASIRKU_BACKUP_MIRROR%\backup-%STAMP%>> "%LOG%"
      forfiles /p "%KASIRKU_BACKUP_MIRROR%" /m "backup-*" /d -%KASIRKU_MIRROR_KEEP_DAYS% /c "cmd /c if @isdir==TRUE rmdir /s /q @path" 2>nul
    )
  ) else (
    echo [%STAMP%] [PERINGATAN] folder salinan kedua tidak ada: %KASIRKU_BACKUP_MIRROR%>> "%LOG%"
  )
)

rem Hapus backup lama (hanya folder backup-*, bukan file lain)
forfiles /p "%KASIRKU_BACKUP_DIR%" /m "backup-*" /d -%KASIRKU_KEEP_DAYS% /c "cmd /c if @isdir==TRUE rmdir /s /q @path" 2>nul

echo Done.
exit /b 0
