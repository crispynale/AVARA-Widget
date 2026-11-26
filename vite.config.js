import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'
import fs from 'fs'
import path from 'path'

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
    // Check if HTTPS is explicitly enabled via env or if we have certificates in backend
    const backendDir = path.resolve(__dirname, 'backend');
    const hasCertificates = fs.existsSync(path.join(backendDir, 'key.pem')) && 
                            fs.existsSync(path.join(backendDir, 'cert.pem'));
    
    const useHttps = process.env.VITE_HTTPS === 'true';
    
    const protocol = useHttps ? 'https' : 'http';
    const wsProtocol = useHttps ? 'wss' : 'ws';
    const target = `${protocol}://localhost:8080`;
    const wsTarget = `${wsProtocol}://localhost:8080`;

    return {
        plugins: [
            react(),
            useHttps ? basicSsl() : null
        ].filter(Boolean),
        optimizeDeps: {
            include: [
                'react',
                'react-dom',
                'antd',
                '@ant-design/icons',
                'three',
                '@react-three/fiber',
                '@react-three/drei',
                'framer-motion',
                'lucide-react',
                'lottie-react',
                'axios',
                'matter-js',
                'clsx',
                'tailwind-merge'
            ]
        },
        build: {
            chunkSizeWarningLimit: 3000
        },
        server: {
            host: '0.0.0.0', // Allow connections from common names and IP addresses on the network
            port: 5173,      // Ensure we use a consistent port
            https: useHttps,
            watch: {
                ignored: ['**/backend/.venv/**', '**/backend/venv/**']
            },
            proxy: {
                '/stt': { target, secure: false },
                '/proactive-prompt': { target, secure: false },
                '/upload-rag': { target, secure: false },
                '/api': { target, secure: false },
                '/ws': {
                    target: wsTarget,
                    ws: true,
                    changeOrigin: true,
                    secure: false
                }
            }
        },
        preview: {
            host: '0.0.0.0',
            port: 5173,
            https: useHttps,
            proxy: {
                '/stt': { target, secure: false },
                '/proactive-prompt': { target, secure: false },
                '/upload-rag': { target, secure: false },
                '/api': { target, secure: false },
                '/ws': {
                    target: wsTarget,
                    ws: true,
                    changeOrigin: true,
                    secure: false
                }
            }
        }
    };
})
