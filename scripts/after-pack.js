// electron-builder afterPack 훅: 패키징된 .app 전체를 애드혹 서명한다.
// identity:null 이면 electron-builder 가 서명을 건너뛰어 메인 바이너리에 링커 서명만 남고
// 번들 서명이 깨진 상태("code has no resources but signature indicates they must be present")가 된다.
// 이 상태로 배포되면 인앱 업데이트 후 macOS 가 "악성코드" 로 판정해 실행을 막는다.
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appPath = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`
  );
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appPath], {
    stdio: 'inherit',
  });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], {
    stdio: 'inherit',
  });
  console.log(`  • ad-hoc signed ${appPath}`);
};
