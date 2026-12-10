; GameIndex — custom uninstaller page: optional user-data deletion.
;
; electron-builder auto-includes this file in both the installer and
; uninstaller builds. Only the uninstaller hooks below are used:
;
;   * `customUnWelcomePage` replaces the stock uninstall welcome page with
;     a page carrying an unchecked-by-default "Also delete my user data"
;     checkbox, so a normal uninstall removes only the program files,
;     shortcuts and registry entries (deleteAppDataOnUninstall stays false
;     in electron-builder.yml) and keeps %APPDATA%\GameIndex untouched.
;   * `customUnInstallSection` runs after the stock uninstall section; when
;     the box was ticked it removes the same $APPDATA folders the template
;     itself would delete under deleteAppDataOnUninstall.
;
; Silent uninstalls never show the page, the state variable stays unset,
; and nothing extra is deleted (scripted `--delete-app-data` uninstalls
; keep working through the template's own handling).
;
; Known limitation: the page text is English-only. Custom MUI pages do not
; pick up the installer's language strings without extra wiring.

!include nsDialogs.nsh

Var GameIndexDeleteUserData
Var GameIndexDeleteUserDataCheckbox

!macro customUnWelcomePage
  !insertmacro MUI_HEADER_TEXT "Uninstall GameIndex" "Choose what to remove"
  Page custom un.GameIndexDeleteDataPage un.GameIndexDeleteDataPageLeave
!macroend

Function un.GameIndexDeleteDataPage
  ${NSD_CreateLabel} 0u 0u 100% 36u "GameIndex will be removed from this computer. Your library, settings and saves are kept unless you choose otherwise below."
  Pop $0
  ${NSD_CreateCheckbox} 0u 52u 100% 12u "Also delete my user data (library, settings and saves)"
  Pop $GameIndexDeleteUserDataCheckbox
  ${NSD_SetState} $GameIndexDeleteUserDataCheckbox ${CBS_NOTCHECKED}
  ${NSD_CreateLabel} 0u 72u 100% 24u "Deleting user data cannot be undone."
  Pop $0
FunctionEnd

Function un.GameIndexDeleteDataPageLeave
  ${NSD_GetState} $GameIndexDeleteUserDataCheckbox $GameIndexDeleteUserData
FunctionEnd

!macro customUnInstallSection
  ${If} $GameIndexDeleteUserData == "1"
    DetailPrint "Deleting GameIndex user data..."
    RMDir /r "$APPDATA\${APP_FILENAME}"
    !ifdef APP_PRODUCT_FILENAME
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
    !endif
    !ifdef APP_PACKAGE_NAME
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    !endif
  ${EndIf}
!macroend

; Selective program-file removal, replacing the stock whole-folder
; `RMDir /r "$INSTDIR"`. Only the files/directories electron-builder
; installs are deleted; anything else the user placed inside the install
; folder (e.g. game folders next to the executable on a custom path like
; G:\GameIndex) is left untouched, on uninstall and on update alike. The
; install folder itself is removed only if it ends up empty. The running
; uninstaller executable is deliberately not deleted here (stock behavior:
; it is left to the OS/session end, and the non-recursive RMDir above it
; simply fails while it exists).
;
; Known limits: content placed inside the program-owned `resources\` or
; `locales\` directories is removed with them, and the first update *from*
; a build predating this script still runs that build's uninstaller
; (whole-folder removal) — preservation applies from the first update
; made by a build that ships this script.
!macro customRemoveFiles
  SetOutPath $TEMP

  RMDir /r "$INSTDIR\locales"
  RMDir /r "$INSTDIR\resources"

  Delete "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  Delete "$INSTDIR\chrome_100_percent.pak"
  Delete "$INSTDIR\chrome_200_percent.pak"
  Delete "$INSTDIR\d3dcompiler_47.dll"
  Delete "$INSTDIR\dxcompiler.dll"
  Delete "$INSTDIR\dxil.dll"
  Delete "$INSTDIR\elevate.exe"
  Delete "$INSTDIR\ffmpeg.dll"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\libEGL.dll"
  Delete "$INSTDIR\libGLESv2.dll"
  Delete "$INSTDIR\LICENSE.electron.txt"
  Delete "$INSTDIR\LICENSES.chromium.html"
  Delete "$INSTDIR\resources.pak"
  Delete "$INSTDIR\snapshot_blob.bin"
  Delete "$INSTDIR\v8_context_snapshot.bin"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\vk_swiftshader.dll"
  Delete "$INSTDIR\vulkan-1.dll"

  ; Only succeeds when the folder is now empty (or holds just the running
  ; uninstaller); preserved user content keeps the folder in place.
  RMDir "$INSTDIR"
!macroend
