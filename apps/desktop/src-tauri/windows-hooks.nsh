; Add the Lumcroft install folder, which holds lumcroft.exe, to the user PATH.
; The hook body runs after the installer copies the app and its resources.
; The uninstaller removes the folder again unless this is an in-place update.

${StrStr}
${UnStrRep}

!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $0 HKCU "Environment" "Path"
  ${StrStr} $1 ";$0;" ";$INSTDIR;"
  ${If} $1 == ""
    ${If} $0 == ""
      WriteRegExpandStr HKCU "Environment" "Path" "$INSTDIR"
    ${Else}
      WriteRegExpandStr HKCU "Environment" "Path" "$0;$INSTDIR"
    ${EndIf}
  ${EndIf}
  SendMessage 0xFFFF 0x001A 0 "STR:Environment" /TIMEOUT=5000
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ReadRegStr $0 HKCU "Environment" "Path"
    ${UnStrRep} $1 "$0" ";$INSTDIR" ""
    ${UnStrRep} $2 "$1" "$INSTDIR;" ""
    ${If} $2 == "$INSTDIR"
      StrCpy $2 ""
    ${EndIf}
    WriteRegExpandStr HKCU "Environment" "Path" "$2"
    SendMessage 0xFFFF 0x001A 0 "STR:Environment" /TIMEOUT=5000
  ${EndIf}
!macroend
