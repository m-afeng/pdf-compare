#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: LicenseRef-MITNC-1.1
# Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
"""生成 PDF 对比工具的**测试样本**（只写临时目录，不改动项目内任何已有文件）。

产物目录：<tempfile.gettempdir()>/pdfcompare-test/
  L.pdf      12 页中文合同（第一条…第十二条），页脚「第 N 页 / 共 12 页」
  L2.pdf     与 L.pdf 仅 3 处差异：第 2 页金额 480,000→520,000、第 5 页新增一句、
             第 9 页保密期限 三年→五年；其余 9 页逐字相同
  Acover.pdf 封面 + make_samples.py 的 A 版 3 页（第 2/3/4 页与 A.pdf 第 1/2/3 页逐字相同）
  enc.pdf    真正加密的 PDF：Standard handler，R2/V1，40-bit RC4，
             用户密码 secret / owner 密码 owner / 权限 -1，2 页英文

L / L2 / Acover 用 Chrome 的 `--print-to-pdf` 打印（复用 make_samples.py 的
build_html/page_html 与同一套 A4 版式）；enc.pdf 用纯 Python（hashlib + 自实现 RC4）
手工拼字节，包含正确的 xref / trailer，并用 U = RC4(Key, PAD) 做自检。

enc.pdf 的加密细节（PDF 1.4 标准安全处理器 / R 2 / V 1 / 40-bit RC4）：
  PAD 32 字节常量；O = RC4(MD5(pad(owner))[:5], pad(user))；
  P 按小端 32 位打包；文件 ID 随机 16 字节（trailer 两段相同）；
  Key = MD5(pad(user) + O + P + ID)[:5]；U = RC4(Key, PAD)；
  对象密钥 = MD5(Key + 低3字节对象号 + 低2字节代号)[:10]
  （规范 Algorithm 1；注意不是 4+4 字节，见 object_key() 的说明与实测证据）。

用法：
    python3 tools/make_test_samples.py
"""
import difflib
import hashlib
import html
import importlib.util
import os
import re
import struct
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(tempfile.gettempdir(), 'pdfcompare-test')
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
USER_DATA_DIR = os.path.join(tempfile.gettempdir(), 'pdfcompare-chrome-test')
PAGE_COUNT = 12
FOOTER_TOTAL = PAGE_COUNT

# 直接 import 既有的生成脚本（只读导入，不执行它的 main()，不改动其任何内容）
def _load_base():
    path = os.path.join(HERE, 'make_samples.py')
    spec = importlib.util.spec_from_file_location('pdfcompare_make_samples', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


BASE = _load_base()


# --------------------------------------------------------------------------
# 一、L / L2：12 页中文合同
# --------------------------------------------------------------------------
# 占位符：{amount} -> 第 2 页合同金额；{secrecy} -> 第 9 页保密期限
# 第 5 页的差异是在末尾**新增**一段，所以单独处理。
PAGE_SPECS = [
    (
        '第一条 合作主体与背景',
        [
            '甲方：云启科技有限公司（以下简称“甲方”）；乙方：星海数据服务有限公司（以下简称“乙方”）。',
            '甲乙双方本着平等自愿、诚实信用的原则，就甲方采购乙方的数据处理服务事宜，经友好协商，'
            '依据《中华人民共和国民法典》及相关法律法规，订立本合同。',
        ],
    ),
    (
        '第二条 合同金额与支付方式',
        [
            '合同金额：人民币 {amount} 元整，已包含税费、差旅费及全部实施费用。',
            '甲方应在合同签订后 10 个工作日内支付合同总金额的 30% 作为首期款，余款按月度验收进度分期支付。',
            '乙方应在收到款项后 5 个工作日内向甲方开具增值税专用发票，发票内容为“信息技术服务”。',
        ],
    ),
    (
        '第三条 服务期限',
        [
            '服务期限自 2026 年 5 月 1 日起至 2027 年 4 月 30 日止，共 12 个月。',
            '合同期满前 60 日，任一方均可书面提出续签意向，续签期限与条件由双方另行协商确定。',
        ],
    ),
    (
        '第四条 交付与验收',
        [
            '乙方应于每月 5 日前提交上月度分析报告，报告应包含数据概览、异常说明与改进建议。',
            '甲方应在收到报告后 7 个工作日内完成验收；逾期未提出书面异议的，视为验收通过。',
        ],
    ),
    (
        '第五条 数据治理与报告',
        [
            '乙方应按季度组织数据质量评审，并在评审结束后 5 个工作日内向甲方提交评审纪要。',
            '乙方应持续维护标签字典与数据标准文档，确保与甲方内部规范保持一致。',
        ],
    ),
    (
        '第六条 知识产权',
        [
            '合作过程中形成的分析模型、标签体系及衍生数据成果，其知识产权归甲方所有。',
            '乙方保留通用方法论的使用权，但不得向第三方披露甲方业务细节与数据口径。',
        ],
    ),
    (
        '第七条 数据合规',
        [
            '乙方应遵守《个人信息保护法》《数据安全法》等法律法规，不得超范围采集、存储或对外提供用户数据。',
            '因乙方违规处理数据引发的行政处罚或第三方索赔，由乙方自行承担并赔偿甲方由此产生的损失。',
        ],
    ),
    (
        '第八条 违约责任',
        [
            '任何一方违反本合同约定的，应向守约方支付相当于合同总金额 20% 的违约金。',
            '违约金不足以弥补实际损失的，违约方还应就差额部分予以赔偿。',
        ],
    ),
    (
        '第九条 保密义务',
        [
            '双方对合作过程中知悉的对方商业秘密、技术资料及用户数据负有保密义务，'
            '保密期限为合同终止后{secrecy}。',
            '保密义务不因合同解除或终止而免除；涉密资料的销毁须经对方书面确认。',
        ],
    ),
    (
        '第十条 合同变更与解除',
        [
            '本合同的任何变更须经双方书面确认后生效，口头变更不产生法律效力。',
            '一方严重违约且经催告 15 日内未纠正的，另一方有权书面通知解除合同。',
        ],
    ),
    (
        '第十一条 争议解决',
        [
            '因本合同引起的争议，双方应友好协商解决；协商期限自一方书面提出之日起 30 日。',
            '协商不成的，提交甲方所在地有管辖权的人民法院诉讼解决。',
        ],
    ),
    (
        '第十二条 其他约定',
        [
            '本合同未尽事宜，由双方另行签订补充协议，补充协议与本合同具有同等法律效力。',
            '本合同一式肆份，甲乙双方各执贰份，自双方盖章之日起生效。',
        ],
    ),
]

# 与 make_samples.py 一致的版式（A4、210mm×297mm 固定页、serif 中文字体、页脚位置）
DOC_CSS = """
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #fff; font-family: "Songti SC", "PingFang SC", serif; color: #1a1a1a; }
  .page { width: 210mm; height: 297mm; padding: 22mm 20mm 18mm; position: relative; page-break-after: always;
          overflow: hidden; background: #fff; }
  .page:last-child { page-break-after: auto; }
  .doc-head { border-bottom: 2px solid #1a1a1a; padding-bottom: 6mm; margin-bottom: 8mm; }
  .meta { display: flex; justify-content: space-between; font-size: 9pt; letter-spacing: .5pt; color: #444; margin-bottom: 8mm; }
  h1 { font-size: 22pt; letter-spacing: 4pt; text-align: center; margin: 0 0 3mm; font-weight: 700; }
  .sub { text-align: center; font-size: 10.5pt; color: #555; letter-spacing: 1pt; }
  .block { margin-bottom: 5.5mm; font-size: 10.5pt; line-height: 1.85; text-align: justify; }
  h3 { font-size: 11.5pt; margin: 0 0 2mm; font-weight: 700; }
  p { margin: 0 0 1.6mm; }
  .strong { font-weight: 700; }
  .sign { display: flex; gap: 20mm; margin-top: 18mm; }
  .sig { flex: 1; text-align: center; font-size: 10pt; color: #333; }
  .sig .line { border-bottom: 1px solid #333; height: 16mm; margin-bottom: 2mm; }
  .date { margin-top: 8mm; font-size: 10pt; color: #333; }
  .pfoot { position: absolute; left: 20mm; right: 20mm; bottom: 10mm; border-top: .5pt solid #bbb;
            padding-top: 2mm; font-size: 8pt; color: #777; }
"""

DOC_HEAD = (
    '<div class="doc-head">'
    '<div class="meta"><span>合同编号：HT-2026-0417</span><span>版本：归档终稿</span></div>'
    '<h1>产品合作合同</h1>'
    '<div class="sub">归档终稿</div>'
    '</div>'
)

SIGN_BLOCK = (
    '<div class="sign">'
    '<div class="sig"><div class="line"></div><span>甲方（盖章）</span></div>'
    '<div class="sig"><div class="line"></div><span>乙方（盖章）</span></div>'
    '</div>'
    '<div class="date">签订日期：2026 年 4 月 17 日</div>'
)

L2_DIFF = {
    1: ('amount', '480,000', '520,000'),
    4: ('insert', None, '乙方应在每季度末提交数据治理报告。'),
    8: ('secrecy', '三年', '五年'),
}


def build_pages(variant):
    """variant: 'L' 或 'L2'。返回 12 个 dict(heading, paras)。"""
    amount, secrecy, extra_p5 = '480,000', '三年', None
    if variant == 'L2':
        amount = L2_DIFF[1][2]
        secrecy = L2_DIFF[8][2]
        extra_p5 = L2_DIFF[4][2]
    pages = []
    for idx, (heading, paras) in enumerate(PAGE_SPECS):
        flat = []
        for p in paras:
            flat.append(p.replace('{amount}', amount).replace('{secrecy}', secrecy))
        if idx == 4 and extra_p5:
            flat.append(extra_p5)
        pages.append({'heading': heading, 'paras': flat})
    return pages


def render_page_body(idx, page):
    e = html.escape
    parts = []
    if idx == 0:
        parts.append(DOC_HEAD)
    paragraphs = ''.join('<p>%s</p>' % e(p) for p in page['paras'])
    parts.append('<div class="block"><h3>%s</h3>%s</div>' % (e(page['heading']), paragraphs))
    if idx == PAGE_COUNT - 1:
        parts.append(SIGN_BLOCK)
    return ''.join(parts)


def build_contract_html(variant):
    pages = build_pages(variant)
    chunks = []
    for idx, page in enumerate(pages):
        footer = '<div class="pfoot"><span>第 %d 页 / 共 %d 页</span></div>' % (idx + 1, FOOTER_TOTAL)
        chunks.append('<div class="page">%s%s</div>' % (render_page_body(idx, page), footer))
    return (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<style>%s</style></head><body>%s</body></html>' % (DOC_CSS, ''.join(chunks))
    )


# --------------------------------------------------------------------------
# 二、Acover：封面 + make_samples 的 A 版 3 页
# --------------------------------------------------------------------------
COVER_CSS = """
  .cover { width: 210mm; height: 297mm; padding: 28mm 20mm 20mm; page-break-after: always;
           overflow: hidden; background: #fff; position: relative;
           display: flex; flex-direction: column; justify-content: center; text-align: center;
           font-family: "Songti SC", "PingFang SC", serif; color: #1a1a1a; }
  .cover-label { font-size: 12pt; letter-spacing: 8pt; color: #444; margin-bottom: 18mm; }
  .cover-title { font-size: 34pt; letter-spacing: 10pt; font-weight: 700; margin: 0 0 16mm; }
  .cover-code { font-size: 10.5pt; letter-spacing: 1pt; color: #555; }
  .cover-rule { width: 60mm; border-top: 1.5pt solid #1a1a1a; margin: 12mm auto 0; }
"""

COVER_HTML = (
    '<div class="cover">'
    '<div class="cover-label">内部归档</div>'
    '<h1 class="cover-title">产品合作合同</h1>'
    '<div class="cover-rule"></div>'
    '<div class="cover-code">编号：HT-2026-0417</div>'
    '</div>'
)


def build_acover_html():
    """在 make_samples.py 的 A 版第 1 页之前插入一页封面。

    A 版的 3 页 HTML 原样保留，因此 Acover 的第 2/3/4 页与 A.pdf 第 1/2/3 页逐字相同。
    """
    base_html = BASE.build_html('A')
    injected = base_html.replace('<body>', '<body>' + COVER_HTML, 1)
    injected = injected.replace('</style>', COVER_CSS + '</style>', 1)
    if injected == base_html:
        raise RuntimeError('封面注入失败：未找到 <body> / </style>')
    return injected


# --------------------------------------------------------------------------
# 三、Chrome 打印
# --------------------------------------------------------------------------
def html_to_pdf(html_str, out_path, tag):
    tmp_html = os.path.join(tempfile.gettempdir(), 'pdfcompare-test-%s.html' % tag)
    with open(tmp_html, 'w', encoding='utf-8') as f:
        f.write(html_str)
    cmd = [
        CHROME,
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-crashpad',
        '--disable-breakpad',
        '--user-data-dir=' + USER_DATA_DIR,
        '--no-pdf-header-footer',
        '--virtual-time-budget=5000',
        '--print-to-pdf=' + out_path,
        'file://' + tmp_html,
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not os.path.exists(out_path):
        raise RuntimeError('Chrome 未生成 %s（HTML=%s）' % (out_path, tmp_html))
    return tmp_html


def count_pages(pdf_path):
    """/Type /Page 的对象个数（排除 /Type /Pages）。"""
    with open(pdf_path, 'rb') as f:
        data = f.read()
    return len(re.findall(rb'/Type\s*/Page(?!s)', data))


# --------------------------------------------------------------------------
# 四、enc.pdf：纯 Python 手写 Standard Security Handler (R2 / V1 / 40-bit RC4)
# --------------------------------------------------------------------------
PAD = bytes([
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
    0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
])
ENC_USER_PW = 'secret'
ENC_OWNER_PW = 'owner'
ENC_PERM = -1


def rc4(key, data):
    """标准 RC4（有状态地遍历 256 字节 S 盒）。"""
    s = list(range(256))
    j = 0
    for i in range(256):
        j = (j + s[i] + key[i % len(key)]) % 256
        s[i], s[j] = s[j], s[i]
    i = j = 0
    out = bytearray()
    for byte in data:
        i = (i + 1) % 256
        j = (j + s[i]) % 256
        s[i], s[j] = s[j], s[i]
        out.append(byte ^ s[(s[i] + s[j]) % 256])
    return bytes(out)


def pad_password(pw):
    return (pw.encode('latin-1') + PAD)[:32]


def md5(data):
    return hashlib.md5(data).digest()


def object_key(key, num, gen=0):
    """每个对象一把 10 字节密钥（40-bit key 时 min(len(key)+5, 16) = 10）。

    注意：PDF 规范 Algorithm 1（ISO 32000-1 §7.6.2 中「Algorithm 1: Encryption of
    data using the RC4 or AES algorithms」b 步）是：把 n 字节的文件密钥扩展成 n+5 字节，
    **追加对象号的低 3 字节、再追加代号（generation）的低 2 字节**（低位在前），
    然后对整个 n+5 字节做 MD5，取前 min(n+5, 16) 字节。

    这里刻意不用 `struct.pack('<I', num) + struct.pack('<I', gen)`（4+4 字节）：
    4+4 会算出完全不同的对象密钥。实测（macOS PDFKit / pdf.js 4.x）用 4+4 写出来的
    文件虽然能通过密码校验（U 与 RC4(Key, PAD) 一致），但内容流会解成乱码；改成
    3+2 后两个读取器都能正确解密并取回文本。pypdf / qpdf 的源码注释引用的也是
    「low-order 3 bytes of the object number, low-order 2 bytes of the generation
    number」，与实测一致。
    """
    n = min(len(key) + 5, 16)
    low = struct.pack('<I', num & 0xFFFFFF)[:3] + struct.pack('<I', gen & 0xFFFF)[:2]
    return md5(key + low)[:n]


def stream_object(raw, extra=b''):
    body = b'<< ' + extra + b'/Length %d >>\nstream\n' % len(raw) + raw + b'\nendstream'
    return body


def enc_text_stream(lines):
    """只放文本绘制命令，ASCII。"""
    ops = []
    for text, size, y in lines:
        if any(ch in text for ch in '()\\'):
            raise ValueError('内容流字符串含需转义的字符：%r' % text)
        ops.append('BT /F1 %d Tf 1 0 0 1 72 %d Tm (%s) Tj ET' % (size, y, text))
    return ('\n'.join(ops) + '\n').encode('latin-1')


ENC_PAGE1 = [
    ('CONFIDENTIAL AGREEMENT', 18, 720),
    ('PROTECTED SAMPLE', 12, 690),
    ('Encrypted with the PDF standard security handler, R2 / V1, 40-bit RC4.', 10, 640),
    ('User password: secret', 10, 610),
    ('Page 1 of 2', 10, 580),
]
ENC_PAGE2 = [
    ('CONFIDENTIAL AGREEMENT', 18, 720),
    ('PROTECTED SAMPLE', 12, 690),
    ('Second page of the encrypted sample.', 10, 640),
    ('Page 2 of 2', 10, 580),
]


def make_encrypted_pdf(path, user_pw=ENC_USER_PW, owner_pw=ENC_OWNER_PW, perm=ENC_PERM):
    pad_user = pad_password(user_pw)
    pad_owner = pad_password(owner_pw)

    # 1) O = RC4(MD5(pad(owner))[0:5], pad(user))
    o_value = rc4(md5(pad_owner)[:5], pad_user)

    # 2) P 用小端 32 位打包；-1 -> ff ff ff ff
    p_bytes = struct.pack('<i', perm)

    # 3) 文件 ID（随机 16 字节，trailer 里两段相同）
    file_id = os.urandom(16)

    # 4) 加密密钥 Key = MD5(pad(user) + O + P + ID)[0:5]  （40-bit）
    key = md5(pad_user + o_value + p_bytes + file_id)[:5]

    # 5) U = RC4(Key, PAD)
    u_value = rc4(key, PAD)

    # 6) 对象：1 Catalog / 2 Pages / 3-4 Page / 5-6 Content / 7 Font / 8 Encrypt
    enc_dict = (
        '<< /Filter /Standard /V 1 /R 2 /Length 40 /O <%s> /U <%s> /P %d >>'
        % (o_value.hex(), u_value.hex(), perm)
    ).encode('latin-1')

    raw_content_1 = enc_text_stream(ENC_PAGE1)
    raw_content_2 = enc_text_stream(ENC_PAGE2)

    page_dict = (
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] '
        b'/Resources << /Font << /F1 7 0 R >> /ProcSet [/PDF /Text] >> /Contents %d 0 R >>'
    )

    objs = [
        (1, 0, b'<< /Type /Catalog /Pages 2 0 R >>'),
        (2, 0, b'<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'),
        (3, 0, page_dict % 5),
        (4, 0, page_dict % 6),
        (5, 0, stream_object(rc4(object_key(key, 5), raw_content_1))),
        (6, 0, stream_object(rc4(object_key(key, 6), raw_content_2))),
        (7, 0, b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
        (8, 0, enc_dict),  # /Encrypt 字典自身不加密
    ]

    out = bytearray(b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
    offsets = {}
    for num, gen, body in objs:
        offsets[num] = len(out)
        out += ('%d %d obj\n' % (num, gen)).encode('latin-1')
        out += body
        out += b'\nendobj\n'

    xref_off = len(out)
    size = max(offsets) + 1
    out += ('xref\n0 %d\n' % size).encode('latin-1')
    out += b'0000000000 65535 f \n'
    for num in range(1, size):
        if num not in offsets:
            raise RuntimeError('对象号不连续：缺少 %d' % num)
        out += ('%010d 00000 n \n' % offsets[num]).encode('latin-1')

    id_hex = file_id.hex()
    out += (
        'trailer\n<< /Size %d /Root 1 0 R /Encrypt 8 0 R /ID [<%s> <%s>] >>\n'
        'startxref\n%d\n%%%%EOF\n' % (size, id_hex, id_hex, xref_off)
    ).encode('latin-1')

    with open(path, 'wb') as f:
        f.write(bytes(out))

    return {
        'key': key,
        'o': o_value,
        'u': u_value,
        'pad_user': pad_user,
        'pad_owner': pad_owner,
        'file_id': file_id,
        'perm': perm,
        'stream1_plain': raw_content_1,
        'stream2_plain': raw_content_2,
    }


def check_encrypted_pdf(path, user_pw=ENC_USER_PW):
    """从文件字面上重新解析：/Encrypt、/Filter /Standard、/ID，并重算 Key 校验 U。"""
    with open(path, 'rb') as f:
        data = f.read()
    problems = []
    if b'/Encrypt 8 0 R' not in data:
        problems.append('trailer 缺少 /Encrypt 引用')
    if b'/Filter /Standard' not in data:
        problems.append('缺少 /Filter /Standard')
    if not re.search(rb'/ID \[<([0-9a-f]{32})> <([0-9a-f]{32})>\]', data):
        problems.append('缺少 /ID')
    id_m = re.search(rb'/ID \[<([0-9a-f]{32})>', data)
    o_m = re.search(rb'/O <([0-9a-f]+)>', data)
    u_m = re.search(rb'/U <([0-9a-f]+)>', data)
    p_m = re.search(rb'/P (-?\d+)', data)
    if not (id_m and o_m and u_m and p_m):
        problems.append('/ID 或 /O /U /P 解析失败')
        raise AssertionError('enc.pdf 自检失败：%s' % '; '.join(problems))

    file_id = bytes.fromhex(id_m.group(1).decode())
    o_file = bytes.fromhex(o_m.group(1).decode())
    u_file = bytes.fromhex(u_m.group(1).decode())
    p_file = int(p_m.group(1))

    # 用文件里的 O / P / ID 重新推导 Key（只依赖用户密码 secret）
    key2 = md5(pad_password(user_pw) + o_file + struct.pack('<i', p_file) + file_id)[:5]
    u_check = rc4(key2, PAD)
    if u_check != u_file:
        problems.append('/U 与 RC4(Key, PAD) 不一致')

    # owner 校验：RC4(MD5(pad(owner))[0:5], O) == pad(user)
    o_check = rc4(md5(pad_password(ENC_OWNER_PW))[:5], o_file)
    if o_check != pad_password(user_pw):
        problems.append('/O 反推不出 pad(user)')

    # 流能被同一把密钥解开
    for num, marker in ((5, b'Page 1 of 2'), (6, b'Page 2 of 2')):
        m = re.search(rb'\n%d 0 obj\n(.*?)\nendobj\n' % num, data, re.S)
        if not m:
            problems.append('缺少对象 %d' % num)
            continue
        body = m.group(1)
        sm = re.search(rb'stream\n(.*?)\nendstream', body, re.S)
        enc = sm.group(1)
        plain = rc4(object_key(key2, num), enc)
        if marker not in plain or not plain.startswith(b'BT '):
            problems.append('对象 %d 流解密结果不符合预期' % num)

    if problems:
        raise AssertionError('enc.pdf 自检失败：%s' % '; '.join(problems))
    return {
        'id_hex': id_m.group(1).decode(),
        'p': p_file,
        'key_hex': key2.hex(),
        'u_ok': True,
        'u_hex': u_file.hex(),
        'o_check_ok': True,
        'streams_ok': True,
    }


# --------------------------------------------------------------------------
# 五、差异页判定（基于每页正文 HTML，去掉标签后逐字比较）
# --------------------------------------------------------------------------
def page_texts(pages):
    texts = []
    for page in pages:
        raw = page['heading'] + ''.join(page['paras'])
        plain = html.unescape(re.sub(r'<[^>]+>', '', raw))
        texts.append(plain)
    return texts


def compare_pages(a_pages, b_pages):
    a_texts = page_texts(a_pages)
    b_texts = page_texts(b_pages)
    diffs = []
    for i, (ta, tb) in enumerate(zip(a_texts, b_texts)):
        if ta != tb:
            sm = difflib.SequenceMatcher(None, ta, tb)
            changes = []
            for tag, i1, i2, j1, j2 in sm.get_opcodes():
                if tag == 'equal':
                    continue
                changes.append(('-' + ta[i1:i2] + ' +' + tb[j1:j2]).strip())
            diffs.append((i + 1, changes))
    return diffs


# --------------------------------------------------------------------------
# 六、主流程
# --------------------------------------------------------------------------
def main():
    os.makedirs(OUT, exist_ok=True)

    paths = {}
    sizes = {}

    # ---- L / L2 ----
    pages_l = build_pages('L')
    pages_l2 = build_pages('L2')
    for variant, pages in (('L', pages_l), ('L2', pages_l2)):
        out = os.path.join(OUT, variant + '.pdf')
        tmp_html = html_to_pdf(build_contract_html(variant), out, variant)
        paths[variant] = out
        sizes[variant] = os.path.getsize(out)
        print('generated %s  %d bytes  (html: %s)' % (out, sizes[variant], tmp_html))

    # ---- Acover ----
    out = os.path.join(OUT, 'Acover.pdf')
    tmp_html = html_to_pdf(build_acover_html(), out, 'Acover')
    paths['Acover'] = out
    sizes['Acover'] = os.path.getsize(out)
    print('generated %s  %d bytes  (html: %s)' % (out, sizes['Acover'], tmp_html))

    # ---- enc ----
    out = os.path.join(OUT, 'enc.pdf')
    info = make_encrypted_pdf(out)
    paths['enc'] = out
    sizes['enc'] = os.path.getsize(out)
    print('generated %s  %d bytes' % (out, sizes['enc']))

    # ---- 页数断言（必须真的和预期一致，否则说明打印出了问题）----
    expected = {'L': 12, 'L2': 12, 'Acover': 4}
    for name, want in expected.items():
        got = count_pages(paths[name])
        if got != want:
            raise AssertionError('%s 页数 %d != 预期 %d' % (paths[name], got, want))
        print('page-count %-7s %2d (expected %d)' % (name, got, want))
    enc_pages = count_pages(paths['enc'])
    if enc_pages != 2:
        raise AssertionError('enc.pdf 页数 %d != 2' % enc_pages)
    print('page-count %-7s %2d (expected 2)' % ('enc', enc_pages))

    # ---- L2 差异页断言 ----
    diffs = compare_pages(pages_l, pages_l2)
    diff_pages = [d[0] for d in diffs]
    if diff_pages != [2, 5, 9]:
        raise AssertionError('L2 差异页 %s != 预期 [2, 5, 9]' % diff_pages)

    # ---- enc.pdf 自检 ----
    enc_info = check_encrypted_pdf(paths['enc'])

    # ---- 汇报 ----
    print()
    print('=' * 72)
    print('输出目录：%s' % OUT)
    for name in ('L', 'L2', 'Acover', 'enc'):
        print('  %-8s %9d bytes  %s'
              % (name, sizes[name], os.path.abspath(paths[name])))
    print()
    print('L2 差异页（1-based）：%s' % diff_pages)
    for page_no, changes in diffs:
        for c in changes:
            print('  第 %-2d 页  %s' % (page_no, c))
    print()
    print('enc.pdf 自检：/ID=%s…  /P=%d  Key=%s'
          % (enc_info['id_hex'][:16], enc_info['p'], enc_info['key_hex']))
    print('             U = RC4(Key, PAD) 与文件中 /U 一致：%s' % enc_info['u_ok'])
    print('             owner 校验（RC4(MD5(pad(owner))[0:5], O) = pad(user)）：%s'
          % enc_info['o_check_ok'])
    print('             内容流用同一 Key 可解密：%s' % enc_info['streams_ok'])
    print('=' * 72)
    return 0


if __name__ == '__main__':
    sys.exit(main())
