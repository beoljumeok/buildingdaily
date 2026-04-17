// ESLint flat config (ESLint v9+)
// 목적: 방금 겪었던 "import 누락 → 런타임 ReferenceError" 류 버그를 사전에 차단.
// 핵심 규칙: no-undef (선언 안 된 식별자 사용 금지), no-unused-vars (dead import 제거).

import js from '@eslint/js';
import globals from 'globals';

export default [
    // 무시할 경로
    {
        ignores: [
            'node_modules/**',
            'public/public-v2/**',
            'public-v2/**',
            '**/*.min.js'
        ]
    },

    // 기본 권장 규칙
    js.configs.recommended,

    // public/js 의 모듈 코드
    {
        files: ['public/js/**/*.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: {
                ...globals.browser,
                // CDN으로 로드되는 Firebase v10 compat 전역
                firebase: 'readonly',
                // config.js(classic script)에서 정의하는 전역
                CONFIG: 'readonly',
                // CDN 라이브러리 전역 (index.html <script> 태그로 로드)
                pdfjsLib: 'readonly',   // PDF.js
                ExcelJS: 'readonly',    // ExcelJS
                saveAs: 'readonly'      // FileSaver.js
            }
        },
        rules: {
            // === 최우선: 미선언 식별자 사용 차단 (import 누락 버그 감지) ===
            'no-undef': 'error',

            // === dead import / 미사용 변수 ===
            'no-unused-vars': ['warn', {
                // 밑줄 시작은 일부러 안 쓰는 것으로 간주
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
                // 현재 main.js에서 import * as X 로 불러 window에 올리는 패턴이 많아
                // 전부 warn 유지. error로 올리면 노이즈가 큼.
                caughtErrors: 'none'
            }],

            // === 실수 방지용 추가 규칙 ===
            'no-redeclare': 'error',
            'no-dupe-keys': 'error',
            'no-dupe-args': 'error',
            'no-unreachable': 'error',
            'no-constant-condition': ['error', { checkLoops: false }],
            'no-empty': ['warn', { allowEmptyCatch: true }],

            // === 스타일/사용 패턴은 전부 off (점진적 도입) ===
            // 팀 컨벤션이 정해지면 켜기
            'no-prototype-builtins': 'off',
            'no-inner-declarations': 'off'
        }
    },

    // classic-script 파일 (config.js, sw.js 등)
    {
        files: ['public/config.js', 'public/sw.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'script',
            globals: {
                ...globals.browser,
                ...globals.serviceworker
            }
        }
    }
];
