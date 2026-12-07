/**
 * Escudos deportivos de liga por sucursal (#1038) — misma fuente que `01-Logos/escudo-*.svg`.
 * Se exportan como SVG autocontenido para pintarse nítidos a cualquier resolución en DOM y Canvas
 * sin peticiones extra ni dependencias externas.
 */

export const TEMAS_TIENDA = {
  soledad: { nombre: 'Soledad', corto: 'SOLEDAD', acento: '#16366B', secundario: '#FFD447', barra: '#1E488C' },
  salk: { nombre: 'Avenida Salk', corto: 'SALK', acento: '#D72B32', secundario: '#3987E5', barra: '#D72B32' },
  romero: { nombre: 'Coronel Romero', corto: 'ROMERO', acento: '#158A60', secundario: '#FFD447', barra: '#158A60' },
};

export const ESCUDOS_SVG = {
  soledad: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 200" width="180" height="200" role="img" aria-label="Escudo deportivo sucursal Soledad">
  <defs>
    <clipPath id="sol-clip">
      <path d="M90 12 L158 30 L158 102 C158 148 128 176 90 190 C52 176 22 148 22 102 L22 30 Z"/>
    </clipPath>
    <linearGradient id="sol-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1E488C"/>
      <stop offset="100%" stop-color="#102952"/>
    </linearGradient>
    <linearGradient id="sol-gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FFE47A"/>
      <stop offset="100%" stop-color="#F2B81B"/>
    </linearGradient>
  </defs>

  <!-- Outer badge silhouette -->
  <path d="M90 5 L165 25 L165 103 C165 153 132 183 90 197 C48 183 15 153 15 103 L15 25 Z" fill="#16366B"/>
  <path d="M90 9 L161 28 L161 103 C161 150 130 179 90 193 C50 179 19 150 19 103 L19 28 Z" fill="url(#sol-gold)"/>

  <!-- Inner shield field -->
  <g clip-path="url(#sol-clip)">
    <rect x="18" y="10" width="144" height="184" fill="url(#sol-bg)"/>
    <!-- Subtle vertical championship stripes -->
    <rect x="44" y="10" width="22" height="184" fill="#16366B" opacity="0.55"/>
    <rect x="114" y="10" width="22" height="184" fill="#16366B" opacity="0.55"/>
    <!-- Lower red chevron -->
    <path d="M18 118 L90 144 L162 118 L162 194 L18 194 Z" fill="#D72B32"/>
    <path d="M18 114 L90 140 L162 114 L162 120 L90 146 L18 120 Z" fill="#FFD447"/>

    <!-- Radiant sun emblem -->
    <g transform="translate(90 80)">
      <polygon points="0,-42 5,-25 21,-36 16,-19 36,-21 25,-6 42,0 25,6 36,21 16,19 21,36 5,25 0,42 -5,25 -21,36 -16,19 -36,21 -25,6 -42,0 -25,-6 -36,-21 -16,-19 -21,-36 -5,-25" fill="url(#sol-gold)"/>
      <circle r="21" fill="#16366B" stroke="#FFD447" stroke-width="3.5"/>
      <polygon points="0,-13 3.8,-4.2 13.4,-4.2 5.7,1.6 8.5,10.8 0,5.2 -8.5,10.8 -5.7,1.6 -13.4,-4.2 -3.8,-4.2" fill="#FFD447"/>
    </g>

    <!-- Top header bar -->
    <rect x="18" y="12" width="144" height="25" fill="#102952" opacity="0.9"/>
    <text x="90" y="31" text-anchor="middle" fill="#FFD447" font-family="'Archivo', 'Arial Black', 'Segoe UI', sans-serif" font-size="11.5" font-weight="900" letter-spacing="2.4">MATRIZ</text>
  </g>

  <!-- Inner gold trim -->
  <path d="M90 12 L158 30 L158 102 C158 148 128 176 90 190 C52 176 22 148 22 102 L22 30 Z" fill="none" stroke="#16366B" stroke-width="3"/>

  <!-- Name ribbon -->
  <path d="M10 124 L170 124 L162 152 L90 162 L18 152 Z" fill="#16366B" stroke="#FFD447" stroke-width="3.2" stroke-linejoin="round"/>
  <text x="90" y="147" text-anchor="middle" fill="#FFFFFF" font-family="'Archivo', 'Arial Black', 'Segoe UI', sans-serif" font-size="22" font-weight="900" letter-spacing="1.8">SOLEDAD</text>
</svg>`,

  salk: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 200" width="180" height="200" role="img" aria-label="Escudo deportivo sucursal Avenida Salk">
  <defs>
    <clipPath id="salk-clip">
      <path d="M36 16 L144 16 L160 40 L154 114 L90 190 L26 114 L20 40 Z"/>
    </clipPath>
    <linearGradient id="salk-red" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#E83840"/>
      <stop offset="100%" stop-color="#A8181F"/>
    </linearGradient>
    <linearGradient id="salk-bolt" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFF099"/>
      <stop offset="50%" stop-color="#FFD447"/>
      <stop offset="100%" stop-color="#F0AE12"/>
    </linearGradient>
  </defs>

  <!-- Outer dynamic sports silhouette -->
  <path d="M32 9 L148 9 L167 38 L160 117 L90 197 L20 117 L13 38 Z" fill="#16366B"/>
  <path d="M34 13 L146 13 L163 39 L157 115 L90 193 L23 115 L17 39 Z" fill="#FFD447"/>

  <!-- Inner shield field -->
  <g clip-path="url(#salk-clip)">
    <rect x="16" y="14" width="148" height="180" fill="#16366B"/>
    <!-- Dynamic diagonal crimson & electric-blue speed bands -->
    <polygon points="16,144 164,44 164,194 16,194" fill="url(#salk-red)"/>
    <polygon points="16,134 164,34 164,46 16,146" fill="#3987E5"/>
    <polygon points="16,128 164,28 164,33 16,133" fill="#FFD447"/>

    <!-- Top header band -->
    <rect x="16" y="14" width="148" height="24" fill="#102952"/>
    <text x="90" y="31" text-anchor="middle" fill="#FFD447" font-family="'Archivo', 'Arial Black', 'Segoe UI', sans-serif" font-size="11.5" font-weight="900" letter-spacing="2.2">AVENIDA</text>

    <!-- Central lightning bolt badge -->
    <g transform="translate(90 83)">
      <circle r="34" fill="#102952" stroke="#FFD447" stroke-width="3.5"/>
      <polygon points="6,-27 -16,3 -1,3 -8,27 17,-4 2,-4" fill="url(#salk-bolt)" stroke="#16366B" stroke-width="2" stroke-linejoin="round"/>
    </g>
  </g>

  <!-- Inner border -->
  <path d="M36 16 L144 16 L160 40 L154 114 L90 190 L26 114 L20 40 Z" fill="none" stroke="#16366B" stroke-width="3"/>

  <!-- Name ribbon -->
  <path d="M12 124 L168 124 L160 152 L90 162 L20 152 Z" fill="#D72B32" stroke="#FFD447" stroke-width="3.2" stroke-linejoin="round"/>
  <text x="90" y="147" text-anchor="middle" fill="#FFFFFF" font-family="'Archivo', 'Arial Black', 'Segoe UI', sans-serif" font-size="24" font-weight="900" letter-spacing="3">SALK</text>
</svg>`,

  romero: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 200" width="180" height="200" role="img" aria-label="Escudo deportivo sucursal Coronel Romero">
  <defs>
    <clipPath id="rom-clip">
      <path d="M90 12 L156 26 L156 112 L90 190 L24 112 L24 26 Z"/>
    </clipPath>
    <linearGradient id="rom-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#143263"/>
      <stop offset="100%" stop-color="#0E2347"/>
    </linearGradient>
    <linearGradient id="rom-gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FFE680"/>
      <stop offset="100%" stop-color="#EBB014"/>
    </linearGradient>
  </defs>

  <!-- Outer regal hexagonal crest -->
  <path d="M90 5 L163 22 L163 115 L90 197 L17 115 L17 22 Z" fill="#16366B"/>
  <path d="M90 9 L159 24 L159 113 L90 193 L21 113 L21 24 Z" fill="url(#rom-gold)"/>

  <!-- Inner shield field -->
  <g clip-path="url(#rom-clip)">
    <rect x="20" y="10" width="140" height="184" fill="url(#rom-bg)"/>
    <!-- Victory emerald lower field -->
    <polygon points="20,126 90,152 160,126 160,194 20,194" fill="#158A60"/>
    <polyline points="20,126 90,152 160,126" fill="none" stroke="#FFD447" stroke-width="3.5"/>

    <!-- Top header band -->
    <rect x="20" y="12" width="140" height="29" fill="#0C1F3E"/>
    <text x="90" y="34" text-anchor="middle" fill="#FFD447" font-family="'Archivo', 'Arial Black', 'Segoe UI', sans-serif" font-size="11" font-weight="900" letter-spacing="1.6">CORONEL</text>

    <!-- Stylized laurel sprigs left & right -->
    <g fill="#23C48A">
      <ellipse cx="44" cy="66" rx="8" ry="3.5" transform="rotate(-35 44 66)"/>
      <ellipse cx="39" cy="80" rx="8.5" ry="3.5" transform="rotate(-20 39 80)"/>
      <ellipse cx="42" cy="95" rx="8.5" ry="3.5" transform="rotate(8 42 95)"/>
      <ellipse cx="52" cy="108" rx="8" ry="3.5" transform="rotate(32 52 108)"/>

      <ellipse cx="136" cy="66" rx="8" ry="3.5" transform="rotate(35 136 66)"/>
      <ellipse cx="141" cy="80" rx="8.5" ry="3.5" transform="rotate(20 141 80)"/>
      <ellipse cx="138" cy="95" rx="8.5" ry="3.5" transform="rotate(-8 138 95)"/>
      <ellipse cx="128" cy="108" rx="8" ry="3.5" transform="rotate(-32 128 108)"/>
    </g>

    <!-- Colonel rank star + three golden chevrons -->
    <polygon points="90,44 93.4,51.4 101.6,51.4 95,56.2 97.4,64 90,59.2 82.6,64 85,56.2 78.4,51.4 86.6,51.4" fill="url(#rom-gold)"/>
    <g fill="none" stroke="url(#rom-gold)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="62,80 90,67 118,80"/>
      <polyline points="62,95 90,82 118,95"/>
      <polyline points="62,110 90,97 118,110"/>
    </g>
  </g>

  <!-- Inner border -->
  <path d="M90 12 L156 26 L156 112 L90 190 L24 112 L24 26 Z" fill="none" stroke="#16366B" stroke-width="3"/>

  <!-- Name ribbon -->
  <path d="M10 124 L170 124 L162 152 L90 162 L18 152 Z" fill="#16366B" stroke="#FFD447" stroke-width="3.2" stroke-linejoin="round"/>
  <path d="M22 152 L90 161 L158 152" fill="none" stroke="#D72B32" stroke-width="3"/>
  <text x="90" y="147" text-anchor="middle" fill="#FFFFFF" font-family="'Archivo', 'Arial Black', 'Segoe UI', sans-serif" font-size="22" font-weight="900" letter-spacing="1.8">ROMERO</text>
</svg>`,
};

/** Data URL listo para `<img src>` o `ctx.drawImage()` sin llamadas de red. */
export function escudoDataUrl(tienda) {
  const svg = ESCUDOS_SVG[tienda] ?? ESCUDOS_SVG.soledad;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
