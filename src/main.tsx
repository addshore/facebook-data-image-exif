import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './ui/App'
import './ui/style.css'

const root = document.getElementById('root')
if (!root) throw new Error('App root missing')
createRoot(root).render(<React.StrictMode><App /></React.StrictMode>)
