@echo off
cd /d D:\rapport
echo === TYPECHECK === > verify.log
call npm.cmd run type-check >> verify.log 2>&1
echo === LINT === >> verify.log
call npm.cmd run lint:check >> verify.log 2>&1
echo === CONTENT === >> verify.log
call npm.cmd run validate:content >> verify.log 2>&1
echo === TESTS === >> verify.log
call npm.cmd test -- --run >> verify.log 2>&1
echo === ALL DONE === >> verify.log
