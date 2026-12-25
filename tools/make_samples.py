#!/usr/bin/env python3
# SPDX-License-Identifier: LicenseRef-MITNC-1.1
# Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
"""生成用于演示的示例 PDF（A/B/C/D 四个版本），依赖 Chrome 的 --print-to-pdf。"""
import html
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'src', 'web', 'samples')
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

BASE = {
    'title': '产品合作合同',
    'code': 'HT-2026-0417',
    'party_a': '甲方：云启科技有限公司',
    'party_b': '乙方：星海数据服务有限公司',
    'amount': '合同金额：人民币 480,000 元整（¥ 480,000.00）',
    'p1_intro': '甲乙双方本着平等自愿、诚实信用的原则，就甲方采购乙方的数据处理服务事宜，经友好协商，'
                '依据《中华人民共和国民法典》及相关法律法规，订立本合同。',
    'p1_scope': '乙方为甲方提供数据清洗、标签体系搭建与月度分析报告服务，服务范围包括：'
                '① 原始数据标准化处理；② 标签体系设计与维护；③ 每月一次专题分析报告。',
    'p1_note': '服务周期自 2026 年 5 月 1 日起，至 2027 年 4 月 30 日止，共 12 个月。',
    'p2a': '第四条 交付与验收',
    'p2a_body': '乙方应于每月 5 日前提交上月度分析报告，甲方应在收到报告后 7 个工作日内完成验收；'
                '逾期未提出异议的，视为验收通过。',
    'p2b': '第五条 保密义务',
    'p2b_body': '双方对合作过程中知悉的对方商业秘密、技术资料及用户数据负有保密义务，保密期限为合同终止后三年。',
    'p3a': '第八条 违约责任',
    'p3a_body': '任何一方违反本合同约定的，应向守约方支付相当于合同总金额 20% 的违约金；'
               '给守约方造成损失的，还应赔偿实际损失。',
    'p3b': '第十条 争议解决',
    'p3b_body': '因本合同引起的争议，双方应友好协商解决；协商不成的，提交甲方所在地有管辖权的人民法院诉讼解决。',
    'footer': '云启科技有限公司 · 法务部归档',
}

VARIANTS = {
    'A': {
        'subtitle': '终稿',
    },
    'B': {
        'subtitle': '客户回稿',
        'party_b': '乙方：星海数据服务（上海）有限公司',
        'amount': '合同金额：人民币 520,000 元整（¥ 520,000.00）',
        'p2b_body': '双方对合作过程中知悉的对方商业秘密、技术资料及用户数据负有保密义务，保密期限为合同终止后五年。',
        'p2a_body': '乙方应于每月 3 日前提交上月度分析报告，甲方应在收到报告后 5 个工作日内完成验收；'
                    '逾期未提出异议的，视为验收通过。',
    },
    'C': {
        'subtitle': '法务修订',
        'p1_scope': '乙方为甲方提供数据清洗、标签体系搭建与月度分析报告服务，服务范围包括：'
                    '① 原始数据标准化处理；② 标签体系设计与维护；③ 每月一次专题分析报告；'
                    '④ 每季度一次数据治理培训。',
        'p1_note': '服务周期自 2026 年 5 月 1 日起，至 2027 年 4 月 30 日止，共 12 个月。合同期满前 30 日，'
                   '任一方可书面提出续签意向。',
        'p3a_body': '任何一方违反本合同约定的，应向守约方支付相当于合同总金额 30% 的违约金；'
                   '违约金不足以弥补实际损失的，还应就差额部分予以赔偿。',
        'p3b': '第十条 争议解决',
        'p3b_body': '因本合同引起的争议，双方应友好协商解决；协商不成的，任一方均可向合同签订地有管辖权的'
                   '人民法院提起诉讼。合同签订地为上海市浦东新区。',
        'footer': '云启科技有限公司 · 法务部审核稿 · 内部传阅',
    },
    'D': {
        'subtitle': '市场部版本（提案）',
        'title': '产品合作方案',
        'party_a': '甲方：云启科技有限公司 市场部',
        'party_b': '乙方：星海数据服务有限公司 客户成功部',
        'amount': '预估合作预算：人民币 500,000 元整（¥ 500,000.00）',
        'p1_intro': '为推进年度品牌数字化项目，甲乙双方就数据服务合作达成初步意向，'
                    '本方案用于内部立项评审，最终条款以正式合同为准。',
        'p2a': '第四条 里程碑与验收',
        'p2a_body': '乙方应于每月 5 日前提交上月度分析报告，并在每季度末提交阶段性成果汇报；'
                    '甲方应在收到材料后 10 个工作日内完成评审并反馈意见。',
        'p2b': '第五条 品牌使用授权',
        'p2b_body': '经甲方书面授权后，乙方可在案例宣传中使用甲方品牌标识，使用范围限于官方渠道，'
                    '不得用于第三方商业推广。',
        'footer': '云启科技有限公司 · 市场部提案稿',
    },
}


def page_html(title, body):
    return f'<div class="page">{body}<div class="pfoot"><span>{html.escape(title)}</span></div></div>'


def build_html(key):
    v = dict(BASE)
    v.update(VARIANTS[key])
    e = html.escape

    p1 = f"""
      <div class="doc-head">
        <div class="meta">
          <span>合同编号：{e(v['code'])}</span>
          <span>版本：{e(v['subtitle'])}</span>
        </div>
        <h1>{e(v['title'])}</h1>
        <div class="sub">{e(v['subtitle'])}</div>
      </div>
      <div class="block">
        <p class="strong">{e(v['party_a'])}</p>
        <p class="strong">{e(v['party_b'])}</p>
      </div>
      <div class="block">
        <h3>第一条 合作背景</h3>
        <p>{e(v['p1_intro'])}</p>
      </div>
      <div class="block">
        <h3>第二条 服务范围</h3>
        <p>{e(v['p1_scope'])}</p>
      </div>
      <div class="block">
        <h3>第三条 服务周期与费用</h3>
        <p>{e(v['amount'])}</p>
        <p>{e(v['p1_note'])}</p>
      </div>
      <table>
        <tr><th>序号</th><th>服务项</th><th>交付形式</th><th>单价（元）</th></tr>
        <tr><td>1</td><td>数据清洗</td><td>月度数据集</td><td>160,000</td></tr>
        <tr><td>2</td><td>标签体系</td><td>标签字典 + 维护手册</td><td>200,000</td></tr>
        <tr><td>3</td><td>分析报告</td><td>PDF + 汇报会</td><td>120,000</td></tr>
      </table>
    """
    p2 = f"""
      <div class="block">
        <h3>{e(v['p2a'])}</h3>
        <p>{e(v['p2a_body'])}</p>
      </div>
      <div class="block">
        <h3>{e(v['p2b'])}</h3>
        <p>{e(v['p2b_body'])}</p>
      </div>
      <div class="block">
        <h3>第六条 知识产权</h3>
        <p>合作过程中产生的分析模型、标签体系及衍生数据成果，其知识产权归甲方所有；乙方保留通用方法论的使用权。</p>
      </div>
      <div class="block">
        <h3>第七条 数据合规</h3>
        <p>乙方应遵守《个人信息保护法》《数据安全法》等法律法规，不得超范围采集、存储或对外提供用户数据；'
        因乙方违规处理数据引发的责任由乙方自行承担。</p>
      </div>
    """
    p3 = f"""
      <div class="block">
        <h3>{e(v['p3a'])}</h3>
        <p>{e(v['p3a_body'])}</p>
      </div>
      <div class="block">
        <h3>第九条 合同变更与解除</h3>
        <p>本合同的任何变更须经双方书面确认。一方严重违约且经催告 15 日内未纠正的，另一方有权书面解除合同。</p>
      </div>
      <div class="block">
        <h3>{e(v['p3b'])}</h3>
        <p>{e(v['p3b_body'])}</p>
      </div>
      <div class="sign">
        <div class="sig"><div class="line"></div><span>甲方（盖章）</span></div>
        <div class="sig"><div class="line"></div><span>乙方（盖章）</span></div>
      </div>
      <div class="date">签订日期：2026 年 4 月 17 日</div>
    """

    pages = ''.join(
        f'<div class="page">{body}<div class="pfoot">{e(v["footer"])} · 第 {i + 1} 页</div></div>'
        for i, body in enumerate([p1, p2, p3])
    )

    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<style>
  @page {{ size: A4; margin: 0; }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; background: #fff; font-family: "Songti SC", "PingFang SC", serif; color: #1a1a1a; }}
  .page {{ width: 210mm; height: 297mm; padding: 22mm 20mm 18mm; position: relative; page-break-after: always;
           overflow: hidden; background: #fff; }}
  .page:last-child {{ page-break-after: auto; }}
  .doc-head {{ border-bottom: 2px solid #1a1a1a; padding-bottom: 6mm; margin-bottom: 8mm; }}
  .meta {{ display: flex; justify-content: space-between; font-size: 9pt; letter-spacing: .5pt; color: #444; margin-bottom: 8mm; }}
  h1 {{ font-size: 22pt; letter-spacing: 4pt; text-align: center; margin: 0 0 3mm; font-weight: 700; }}
  .sub {{ text-align: center; font-size: 10.5pt; color: #555; letter-spacing: 1pt; }}
  .block {{ margin-bottom: 5.5mm; font-size: 10.5pt; line-height: 1.85; text-align: justify; }}
  h3 {{ font-size: 11.5pt; margin: 0 0 2mm; font-weight: 700; }}
  p {{ margin: 0 0 1.6mm; }}
  .strong {{ font-weight: 700; }}
  table {{ width: 100%; border-collapse: collapse; margin: 4mm 0 6mm; font-size: 9.5pt; }}
  th, td {{ border: 1px solid #9a9a9a; padding: 2mm 3mm; text-align: center; }}
  th {{ background: #f2f2f2; font-weight: 700; }}
  .sign {{ display: flex; gap: 20mm; margin-top: 18mm; }}
  .sig {{ flex: 1; text-align: center; font-size: 10pt; color: #333; }}
  .sig .line {{ border-bottom: 1px solid #333; height: 16mm; margin-bottom: 2mm; }}
  .date {{ margin-top: 8mm; font-size: 10pt; color: #333; }}
  .pfoot {{ position: absolute; left: 20mm; right: 20mm; bottom: 10mm; border-top: .5pt solid #bbb;
            padding-top: 2mm; font-size: 8pt; color: #777; }}
</style></head><body>{pages}</body></html>"""


def main():
    os.makedirs(OUT, exist_ok=True)
    for key in VARIANTS:
        html_str = build_html(key)
        tmp_html = os.path.join(tempfile.gettempdir(), f'pdfcompare-sample-{key}.html')
        with open(tmp_html, 'w', encoding='utf-8') as f:
            f.write(html_str)
        out = os.path.join(OUT, f'{key}.pdf')
        cmd = [CHROME, '--headless=new', '--no-sandbox', '--disable-gpu',
               '--disable-crashpad', '--disable-breakpad',
               '--user-data-dir=' + os.path.join(tempfile.gettempdir(), 'pdfcompare-chrome'),
               '--no-pdf-header-footer', '--virtual-time-budget=5000',
               f'--print-to-pdf={out}', 'file://' + tmp_html]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print('generated', out, os.path.getsize(out))


if __name__ == '__main__':
    sys.exit(main())
