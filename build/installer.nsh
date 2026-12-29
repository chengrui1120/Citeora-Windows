!macro customUnInstall
  ; Keep the login preference during an in-place upgrade. On uninstall,
  ; remove only a login entry that points to this installation of Citeora.
  ${IfNot} ${isUpdated}
    Push $0
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    ${If} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --citeora-login'
    ${OrIf} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--citeora-login"'
    ${OrIf} $0 == '$INSTDIR\${APP_EXECUTABLE_FILENAME} --citeora-login'
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    ${EndIf}
    ClearErrors
    Pop $0
  ${EndIf}
!macroend
