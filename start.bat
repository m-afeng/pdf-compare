@echo off
chcp 65001 >nul
setlocal
set "DIR=%~dp0"

where py >nul 2>&1
if %errorlevel%==0 (
  py -3 "%DIR%src\launcher.py" %*
  goto :done
)

where python >nul 2>&1
if %errorlevel%==0 (
  python "%DIR%src\launcher.py" %*
  goto :done
)

echo 未检测到 Python 3，请先安装 Python 3.8+（https://www.python.org/downloads/）
echo 或者从 GitHub Releases 下载免安装可执行文件直接运行。
pause
exit /b 1

:done
if %errorlevel% neq 0 pause
