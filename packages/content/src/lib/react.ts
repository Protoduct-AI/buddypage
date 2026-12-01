// React の束（版は package.json で固定）。runner が React の形のときだけ読む。
import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as ReactDOMClient from 'react-dom/client'
import * as JsxRuntime from 'react/jsx-runtime'

;(globalThis as Record<string, unknown>).__bp_react = { React, ReactDOM, ReactDOMClient, JsxRuntime }
