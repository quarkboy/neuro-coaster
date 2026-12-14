Unicode True
!include "MUI2.nsh"
!include "x64.nsh"
!define Product "Neuro Coaster"
!define Folder "$LOCALAPPDATA\Programs\NeuroCoaster"
!define Registry "Software\Microsoft\Windows\CurrentVersion\Uninstall\NeuroCoaster"
Name "${Product}"
OutFile "${Target}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

!define MUI_WELCOMEPAGE_TEXT "Install Neuro Coaster for your Windows account. You will need your own RollerCoaster Tycoon 2 files.$\r$\n$\r$\nClose the game and launcher before upgrading. Saves and settings are kept separately in your local application data."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${Source}\licenses\Neuro-Coaster.txt"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Neuro Coaster requires 64-bit Windows." /SD IDOK
    Abort
  ${EndIf}
  IfFileExists "${Folder}\Uninstall.exe" done
  IfFileExists "${Folder}\*.*" 0 done
    MessageBox MB_ICONSTOP "The installation folder already exists. Move it before installing Neuro Coaster." /SD IDOK
    Abort
  done:
FunctionEnd

Section "Neuro Coaster (required)"
  SectionIn RO
  SetShellVarContext current
  StrCpy $INSTDIR "${Folder}"
  SetOutPath "$INSTDIR"
  File /r "${Source}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Neuro Coaster.lnk" "$INSTDIR\NeuroCoaster.cmd" "" "$INSTDIR\game\openrct2.exe"
  WriteRegStr HKCU "${Registry}" "DisplayName" "${Product}"
  WriteRegStr HKCU "${Registry}" "DisplayVersion" "${Version}"
  WriteRegStr HKCU "${Registry}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${Registry}" "DisplayIcon" "$INSTDIR\game\openrct2.exe"
  WriteRegStr HKCU "${Registry}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${Registry}" "NoModify" 1
  WriteRegDWORD HKCU "${Registry}" "NoRepair" 1
SectionEnd

Section /o "Desktop shortcut"
  IfFileExists "$DESKTOP\Neuro Coaster.lnk" done
  CreateShortcut "$DESKTOP\Neuro Coaster.lnk" "$INSTDIR\NeuroCoaster.cmd" "" "$INSTDIR\game\openrct2.exe"
  WriteRegDWORD HKCU "${Registry}" "DesktopShortcut" 1
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  StrCpy $INSTDIR "${Folder}"
  Delete "$SMPROGRAMS\Neuro Coaster.lnk"
  ReadRegDWORD $0 HKCU "${Registry}" "DesktopShortcut"
  ${If} $0 == 1
    Delete "$DESKTOP\Neuro Coaster.lnk"
  ${EndIf}
  !include "${Manifest}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${Registry}"
SectionEnd
