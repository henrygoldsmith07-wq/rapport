@echo off
cd /d D:\rapport
call npm.cmd test -- --run > verify-tests.log 2>&1
echo DONE_MARKER >> verify-tests.log
