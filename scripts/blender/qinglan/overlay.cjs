/** Draw the transparent board frame at the 1920 × 1080 design resolution. */
const fs = require('node:fs'),
  path = require('node:path')
const fromEditor = require('node:module').createRequire(
  path.resolve('backend\u200c', 'editor', 'package.json'),
)
// Prefer an explicitly supplied canvas build; fall back to the editor's copy.
const canvasModule = (() => {
  try {
    return require.resolve('@napi-rs/canvas')
  } catch (err) {
    if (err.code !== 'MODULE_NOT_FOUND') throw err
    return fromEditor.resolve('@napi-rs/canvas')
  }
})()
const { createCanvas, GlobalFonts } = require(canvasModule)
const out = process.env.OUTPUT || path.resolve('backend\u200c', 'kits/gas-station-demo/v2')
const titleFont = process.env.QINGLAN_LATIN_FONT || '/System/Library/Fonts/Supplemental/Arial Bold.ttf'
if (fs.existsSync(titleFont)) GlobalFonts.registerFromPath(titleFont, 'Head')
function graphic(name, w, h, draw) {
  const canvas = createCanvas(w, h),
    c = canvas.getContext('2d')
  c.lineJoin = 'round'
  c.lineCap = 'round'
  const line = (p, col, n = 1, fill = false) => {
    c.beginPath()
    p.forEach(([a, b], i) => (i ? c.lineTo(a, b) : c.moveTo(a, b)))
    if (fill) {
      c.fillStyle = col
      c.closePath()
      c.fill()
    } else {
      c.strokeStyle = col
      c.lineWidth = n
      c.stroke()
    }
  }
  const rect = (x, y, u, v, k) => {
    c.fillStyle = k
    c.fillRect(x, y, u, v)
  }
  const gradient = (x, y, u, v, stops) => {
    const g = c.createLinearGradient(x, y, u, v)
    stops.forEach(([k, t]) => g.addColorStop(k, t))
    return g
  }
  const text = (word, x, y, n, col) => {
    c.font = n + 'px Head, sans-serif'
    c.fillStyle = col
    c.textAlign = 'left'
    c.textBaseline = 'middle'
    c.fillText(word, x, y)
  }
  const disc = (x, y, r, col, stroke = 0) => {
    c.beginPath()
    c.arc(x, y, r, 0, 2 * Math.PI)
    if (stroke) {
      c.strokeStyle = col
      c.lineWidth = stroke
      c.stroke()
    } else {
      c.fillStyle = col
      c.fill()
    }
  }
  draw({ c, line, rect, gradient, text, disc })
  fs.writeFileSync(path.join(out, name + '.png'), canvas.toBuffer('image/png'))
}
const cyan = '#43eedf'
graphic('hud', 1920, 1080, ({ c, line, rect, gradient, disc, text }) => {
  // Vignette is localized to the frame. A large center window stays fully transparent.
  rect(
    0,
    0,
    1920,
    175,
    gradient(0, 0, 0, 175, [
      [0, '#031828df'],
      [0.38, '#03243787'],
      [0.72, '#062e402e'],
      [1, '#03243700'],
    ]),
  )
  rect(
    0,
    753,
    1920,
    327,
    gradient(0, 753, 0, 1080, [
      [0, '#00243500'],
      [0.26, '#04233535'],
      [0.74, '#041a2baa'],
      [1, '#031d2ce7'],
    ]),
  )
  for (const flip of [false, true]) {
    c.save()
    if (flip) {
      c.translate(1920, 0)
      c.scale(-1, 1)
    }
    rect(
      0,
      0,
      76,
      1080,
      gradient(0, 0, 76, 0, [
        [0, '#00172995'],
        [1, '#04365200'],
      ]),
    )
    for (const lower of [false, true]) {
      c.save()
      if (lower) {
        c.translate(0, 1080)
        c.scale(1, -1)
      }
      line(
        [
          [14, 440],
          [14, 44],
          [39, 18],
          [259, 18],
        ],
        '#48cbd766',
        1.5,
      )
      line(
        [
          [23, 97],
          [23, 53],
          [48, 28],
          [60, 28],
        ],
        '#5ff5f1cc',
        2.4,
      )
      line(
        [
          [8, 27],
          [26, 8],
          [84, 8],
        ],
        '#27e0e6',
        2.2,
      )
      line(
        [
          [11, 88],
          [11, 156],
        ],
        '#23ccec95',
        5,
      )
      line(
        [
          [64, 12],
          [419, 12],
          [447, 25],
          [570, 25],
          [591, 42],
          [670, 42],
        ],
        '#48e6e891',
        1.5,
      )
      line(
        [
          [365, 11],
          [414, 11],
          [427, 18],
          [385, 18],
        ],
        '#22ded7cf',
        0,
        true,
      )
      line(
        [
          [498, 23],
          [563, 23],
          [575, 31],
          [521, 31],
        ],
        '#20badb9e',
        0,
        true,
      )
      disc(670, 42, 3, '#43eedf')
      c.restore()
    }
    for (let i = 0; i < 23; i++)
      line(
        [
          [710 + i * 10, 1054],
          [716 + i * 10, 1045],
        ],
        i < 12 ? '#23c7d257' : '#34dce1b5',
        4,
      )
    line(
      [
        [13, 453],
        [13, 628],
      ],
      '#30d1e7a8',
      2,
    )
    line(
      [
        [14, 523],
        [28, 540],
        [14, 557],
      ],
      '#3bf6e3d5',
      1,
      true,
    )
    c.restore()
  }
  // Folded flame motif, separate from the reference site's identity.
  c.save()
  c.translate(60, 36)
  line(
    [
      [29, 1],
      [32, 17],
      [18, 34],
      [16, 47],
      [3, 38],
      [2, 27],
      [11, 17],
    ],
    '#3feee6',
    1,
    true,
  )
  line(
    [
      [37, 12],
      [51, 31],
      [51, 43],
      [43, 52],
      [30, 57],
      [19, 50],
      [22, 39],
    ],
    '#1dc0e7',
    1,
    true,
  )
  line(
    [
      [33, 29],
      [41, 40],
      [40, 47],
      [32, 52],
      [26, 49],
      [27, 40],
    ],
    '#ccf9f8',
    1,
    true,
  )
  c.restore()
  text('QINGLAN    /    GAS  STATION    +    DIGITAL  TWIN', 129, 87, 12, '#90e6e6')
  const g = gradient(0, 24, 0, 89, [
    [0, '#073750e5'],
    [0.78, '#076382eb'],
    [1, '#04a5afd8'],
  ])
  for (let i = 0; i < 3; i++) {
    const x = 690 + i * 183
    let p = [
      [x + 12, 29],
      [x + 161, 29],
      [x + 172, 41],
      [x + 172, 76],
      [x + 162, 87],
      [x, 87],
      [x, 41],
      [x + 12, 29],
    ]
    line(p, g, 1, true)
    line(p, '#25b3cc97', 1.4)
    rect(x + 54, 85, 60, 2, cyan)
    rect(x + 23, 30, 124, 1, '#9ff6f482')
  }
  for (let i = 0; i < 3; i++) {
    const y = 596 + i * 55
    const p = [
      [1769, y],
      [1881, y],
      [1881, y + 44],
      [1758, y + 44],
      [1758, y + 12],
      [1769, y],
    ]
    line(
      p,
      gradient(1758, y, 1881, y, [
        [0, '#082d47bc'],
        [1, '#043b51e6'],
      ]),
      1,
      true,
    )
    line(p, '#3de9ed86', 1.25)
    rect(1878, y + 9, 3, 26, cyan)
  }
  rect(1829, 531, 52, 2, cyan)
  line(
    [
      [55, 849],
      [75, 831],
      [1064, 831],
      [1076, 843],
      [1505, 843],
      [1518, 831],
      [1854, 831],
      [1871, 848],
    ],
    '#8dfdffc2',
    1.55,
  )
  rect(
    77,
    836,
    410,
    2,
    gradient(77, 0, 487, 0, [
      [0, cyan],
      [1, '#00c1d900'],
    ]),
  )
  line(
    [
      [1518, 850],
      [1518, 1014],
    ],
    '#96f6f5d0',
    2,
  )
  line(
    [
      [1550, 850],
      [1852, 850],
      [1871, 868],
      [1871, 1014],
      [1550, 1014],
      [1550, 850],
    ],
    '#03283ca8',
    1,
    true,
  )
  line(
    [
      [1550, 850],
      [1852, 850],
      [1871, 868],
      [1871, 1014],
      [1550, 1014],
      [1550, 850],
    ],
    '#2dcac9dd',
    1.3,
  )
  rect(1552, 850, 4, 54, cyan)
})
