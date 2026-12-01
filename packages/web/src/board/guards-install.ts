// guards.ts を、Excalidraw の読み込みより先に付ける（canvas.tsx の最初の import。ES のモジュールは import の順に動く）。
import { installBoardGuards } from './guards'

installBoardGuards()
