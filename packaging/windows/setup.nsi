Unicode true
RequestExecutionLevel user
ManifestDPIAware true
CRCCheck force
SetDateSave off
SetCompressor zlib
!include "MUI2.nsh"
!include "x64.nsh"

Name "Engineer Factory ${VERSION}"
OutFile "Factory.exe"
!define MUI_ICON "factory.ico"
VIProductVersion "${FILEVERSION}"
VIAddVersionKey "ProductName" "Engineer Factory"
VIAddVersionKey "FileDescription" "Engineer Factory for Ubuntu on WSL 2"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Engineer Factory contributors"
ShowInstDetails show
Page custom Welcome
!define MUI_PAGE_HEADER_TEXT "$(preview)"
!define MUI_PAGE_HEADER_SUBTEXT "Ubuntu-24.04 · WSL 2"
!define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "$(review)"
!define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "$(reviewHint)"
!insertmacro MUI_PAGE_INSTFILES
Page custom InstallGuest
!insertmacro MUI_LANGUAGE "PortugueseBR"
!insertmacro MUI_LANGUAGE "English"

LangString review ${LANG_PORTUGUESEBR} "Confira a prévia da instalação"
LangString review ${LANG_ENGLISH} "Review the installation preview"
LangString reviewHint ${LANG_PORTUGUESEBR} "Leia os detalhes abaixo. A confirmação será solicitada ao avançar."
LangString reviewHint ${LANG_ENGLISH} "Read the details below. Continue to confirm or decline installation."
LangString requirements ${LANG_PORTUGUESEBR} "Use Windows x64 e Ubuntu-24.04 no WSL 2 com WSLg e systemd. Esta versão experimental exige um ambiente descartável."
LangString requirements ${LANG_ENGLISH} "Use Windows x64 and Ubuntu-24.04 on WSL 2 with WSLg and systemd. This experimental build requires a disposable environment."
LangString prepare ${LANG_PORTUGUESEBR} "Preparar WSL e Ubuntu-24.04…"
LangString prepare ${LANG_ENGLISH} "Set up WSL and Ubuntu-24.04…"
LangString authorize ${LANG_PORTUGUESEBR} "Instalar WSL e Ubuntu-24.04 pela Microsoft? Isso pode baixar arquivos, ativar recursos do Windows e exigir reinício. Conclua a criação do usuário Linux e depois abra este instalador novamente."
LangString authorize ${LANG_ENGLISH} "Install WSL and Ubuntu-24.04 from Microsoft? This may download files, enable Windows features and require a restart. Finish creating the Linux user and then reopen this installer."
LangString instructions ${LANG_PORTUGUESEBR} "Já tem o Ubuntu configurado? Veja a prévia abaixo antes de instalar. Para atualizar, conclua as atividades, desative as políticas, faça backup e pare o serviço da Factory no Ubuntu."
LangString instructions ${LANG_ENGLISH} "Already configured Ubuntu? Preview the changes before installing. Before upgrading, finish activities, disable policies, back up data and stop the Factory service in Ubuntu."
LangString preview ${LANG_PORTUGUESEBR} "Ver prévia"
LangString preview ${LANG_ENGLISH} "Preview"
LangString missing ${LANG_PORTUGUESEBR} "Não foi possível iniciar o WSL. Verifique os recursos do Windows e a permissão de administrador."
LangString missing ${LANG_ENGLISH} "Cannot start WSL. Check Windows features and administrator permission."
LangString blocked ${LANG_PORTUGUESEBR} "A prévia falhou. Confira os detalhes, o nome Ubuntu-24.04, a versão do WSL, o usuário Linux e o acesso à pasta temporária. A Factory não foi instalada."
LangString blocked ${LANG_ENGLISH} "Preview failed. Check the details, Ubuntu-24.04 name, WSL version, Linux user and temporary folder access. Factory was not installed."
LangString approve ${LANG_PORTUGUESEBR} "Instalar Engineer Factory ${VERSION} no Ubuntu-24.04? O APT pode baixar dependências. Digite a senha Linux somente na janela do sudo. Escolha Não para sair sem instalar."
LangString approve ${LANG_ENGLISH} "Install Engineer Factory ${VERSION} in Ubuntu-24.04? APT may download dependencies. Enter the Linux password only at the sudo prompt. Choose No to exit without installing."
LangString failed ${LANG_PORTUGUESEBR} "A instalação não foi confirmada. Confira o estado do pacote no Ubuntu antes de tentar novamente."
LangString failed ${LANG_ENGLISH} "Installation was not confirmed. Check package status in Ubuntu before retrying."
LangString open ${LANG_PORTUGUESEBR} "Pacote instalado. Abrir a Factory agora? Para conectar um assistente no Windows, escolha Conectar assistente e depois Windows."
LangString open ${LANG_ENGLISH} "Package installed. Open Factory now? To connect a Windows assistant, choose Connect assistant and then Windows."
LangString launchError ${LANG_PORTUGUESEBR} "Abra Engineer Factory no Ubuntu e confira o WSLg."
LangString launchError ${LANG_ENGLISH} "Open Engineer Factory in Ubuntu and check WSLg."

LangString clients ${LANG_PORTUGUESEBR} "Já instalou? Selecione o cliente e abra o JSON do WSL."
LangString clients ${LANG_ENGLISH} "Already installed? Select a client and open its WSL JSON."
LangString manual ${LANG_PORTUGUESEBR} "No OpenBot, adicione MCP stdio. Copie o nome, o comando e depois um argumento por linha."
LangString manual ${LANG_ENGLISH} "Add a stdio MCP in OpenBot. Copy the name, command and then one argument per line."
LangString accepted ${LANG_PORTUGUESEBR} "Solicitação aceita. Reabra o cliente e teste factory_onboard."
LangString accepted ${LANG_ENGLISH} "Request accepted. Reopen the client and test factory_onboard."
LangString checkClient ${LANG_PORTUGUESEBR} "Confira o Node 24 em Program Files, o JSON, o executável do cliente e conexões existentes."
LangString checkClient ${LANG_ENGLISH} "Check Node 24 in Program Files, the JSON, client executable and existing connections."

Function .onInit
  ${If} ${Silent}
    SetErrorLevel 2
    Quit
  ${EndIf}
  !insertmacro MUI_LANGDLL_DISPLAY
  ${IfNot} ${IsNativeAMD64}
    MessageBox MB_ICONSTOP "$(requirements)"
    SetErrorLevel 2
    Quit
  ${EndIf}
FunctionEnd

Function Welcome
  !insertmacro MUI_HEADER_TEXT "Engineer Factory ${VERSION}" "Windows · WSL 2"
  nsDialogs::Create 1018
  Pop $0
  StrCmp $0 error 0 +2
    Abort
  ${NSD_CreateLabel} 0 4u 100% 32u "$(requirements)"
  Pop $0
  ${NSD_CreateButton} 0 40u 175u 18u "$(prepare)"
  Pop $0
  ${NSD_OnClick} $0 PrepareWSL
  ${NSD_CreateLabel} 0 62u 100% 39u "$(instructions)"
  Pop $0
  ${NSD_CreateLabel} 0 104u 100% 12u "$(clients)"
  Pop $0
  ${NSD_CreateButton} 0 119u 30% 18u "Codex"
  Pop $0
  ${NSD_OnClick} $0 Codex
  ${NSD_CreateButton} 34% 119u 30% 18u "Claude Code"
  Pop $0
  ${NSD_OnClick} $0 Claude
  ${NSD_CreateButton} 68% 119u 30% 18u "OpenBot"
  Pop $0
  ${NSD_OnClick} $0 OpenBot
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:$(preview)"
  nsDialogs::Show
FunctionEnd

Var ClientKind
Function Codex
  Pop $0
  StrCpy $ClientKind "codex"
  Call ConnectClient
FunctionEnd
Function Claude
  Pop $0
  StrCpy $ClientKind "claude"
  Call ConnectClient
FunctionEnd
Function OpenBot
  Pop $0
  StrCpy $ClientKind "openbot"
  Call ConnectClient
FunctionEnd

Function ConnectClient
  IfFileExists "$PROGRAMFILES64\nodejs\node.exe" 0 unavailable
  nsDialogs::SelectFileDialog open "" "JSON (*.json)|*.json"
  Pop $1
  StrCmp $1 "" cancelled
  StrCmp $1 "error" cancelled
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\scripts"
  File "scripts/connect-host.mjs"
  SetOutPath "$PLUGINSDIR\factory"
  File "factory/host-bridge.mjs"
  SetOutPath "$WINDIR"
  nsExec::ExecToStack '"$PROGRAMFILES64\nodejs\node.exe" "$PLUGINSDIR\scripts\connect-host.mjs" "$1" $ClientKind'
  Pop $0
  Pop $2
  StrCmp $0 "2" cancelled
  StrCmp $0 "0" 0 unavailable
  StrCmp $ClientKind "openbot" manual
  MessageBox MB_ICONINFORMATION "$(accepted)"
  Return
  manual:
  MessageBox MB_ICONINFORMATION "$(manual)$\r$\n$\r$\n$2"
  Return
  unavailable:
  MessageBox MB_ICONSTOP "$(checkClient)"
  cancelled:
FunctionEnd

Function PrepareWSL
  Pop $0
  MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONQUESTION "$(authorize)" IDYES proceed
  Return
  proceed:
  ClearErrors
  ExecShell "runas" "$WINDIR\Sysnative\wsl.exe" "--install -d Ubuntu-24.04"
  IfErrors denied
  Quit
  denied:
  MessageBox MB_ICONSTOP "$(missing)"
FunctionEnd

; No user data in the shell program. Verify the extracted helper before invoking it.
!define GUEST '"$WINDIR\Sysnative\wsl.exe" --distribution Ubuntu-24.04 --cd "$PLUGINSDIR" --exec /bin/bash -c'
!define CHECK 'export PATH=/usr/bin:/bin; set -efo pipefail; uname -r | grep -qi microsoft.*WSL2; test $$(sha256sum install-guest.sh | cut -c1-64) = ${HELPERSHA}; exec /bin/bash ./install-guest.sh ./factory.deb ${DEBSHA}'

Var PreviewOK
Section
  nsExec::ExecToLog /TIMEOUT=30000 '"$WINDIR\Sysnative\wsl.exe" --distribution Ubuntu-24.04 --cd ~ --exec /usr/bin/uname -r'
  Pop $0
  StrCmp $0 "0" +2
    Goto blocked
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "install-guest.sh"
  SetCompress off
  File "factory.deb"
  SetCompress auto
  SetOutPath "$WINDIR"
  nsExec::ExecToLog '${GUEST} "${CHECK} --preview wsl"'
  Pop $0
  StrCmp $0 "0" ready
  blocked:
  MessageBox MB_ICONSTOP "$(blocked)"
  SetErrorLevel 2
  Abort
  ready:
  StrCpy $PreviewOK "yes"
SectionEnd

Function InstallGuest
  StrCmp $PreviewOK "yes" +2
    Quit
  StrCpy $PreviewOK ""
  MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONQUESTION "$(approve)" IDYES install
  SetErrorLevel 1
  Quit
  install:
  ClearErrors
  ExecWait '${GUEST} "${CHECK} --install wsl"' $0
  IfErrors failed
  StrCmp $0 "0" installed
  failed:
  MessageBox MB_ICONSTOP "$(failed)"
  SetErrorLevel 3
  Quit
  installed:
  MessageBox MB_YESNO|MB_ICONQUESTION "$(open)" IDNO done
  ClearErrors
  Exec '"$WINDIR\Sysnative\wsl.exe" --distribution Ubuntu-24.04 --cd ~ --exec /opt/engineer-factory/bin/launch'
  IfErrors 0 done
  MessageBox MB_ICONEXCLAMATION "$(launchError)"
  done:
  Quit
FunctionEnd
