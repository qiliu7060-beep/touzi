"""国内资金公式、可比月份、版本和公开输入的确定性回归。"""
from copy import deepcopy
import json
from pathlib import Path
import unittest
import pandas as pd
from touzi.signals.liquidity import money_momentum, score_domestic, WEIGHTS
from touzi.data.domestic_liquidity import parse_operation, policy_change, reserve_change
from touzi.macro_context import validate_context, snapshot_id, INPUT_SOURCES
from touzi.market_calendar import TZ
from datetime import datetime


def money():
    return pd.DataFrame({"m1_yoy": [1,1,1,2,2,2], "m2_yoy": [5]*6}, index=pd.date_range("2026-05-31", periods=6, freq="ME"))


def part():
    return {"status":"ok","score":50.,"value":0.,"observation_date":"2026-11-13","note":"fixture"}


def new_context():
    result=json.loads((Path(__file__).parent/'fixtures/investment-context-v2.json').read_text(encoding='utf-8'))
    result['formula_version']='touzi-macro-v2-liquidity'
    macro=result['macro']
    macro['weights']=dict(zip(('pmi','ppi','fed','cpi','gdp','domestic'),(.24,.20,.16,.12,.08,.20)))
    domestic=score_domestic(money(),part(),part(),'2026-11-16')
    macro['rules']['domestic']={'rule':domestic.name,'score':domestic.score,'state':domestic.state,'explain':domestic.explain,'detail':domestic.detail}
    macro['score']=sum(macro['weights'][k]*v['score'] for k,v in macro['rules'].items())
    for name,key in [('m1','money_m1'),('m2','money_m2'),('policy_rate','cn_policy_rate'),('reserve_ratio','cn_reserve_ratio')]:
        p=domestic.detail['parts'][name]
        module,source,frequency=INPUT_SOURCES[key]
        macro['inputs'][key]={'module':module,'source':source,'frequency':frequency,'observation_date':p['observation_date'],'value':p['value'],'fetched_at':'2026-11-16T17:58:00+08:00','fetch_status':'network','release_at':None,'source_updated_at':None,'availability_policy':'upstream-observed-live'}
    result['snapshot_id']=snapshot_id(result)
    return result


class DomesticTests(unittest.TestCase):
    def test_momentum_and_missing_months(self):
        self.assertEqual(money_momentum(money(),'m1_yoy','2026-11-16')['score'],75)
        self.assertEqual(money_momentum(money(),'m2_yoy','2026-11-16')['score'],50)
        broken=money(); broken.index=pd.to_datetime(['2026-04-30','2026-06-30','2026-07-31','2026-08-31','2026-09-30','2026-10-31'])
        with self.assertRaises(ValueError):money_momentum(broken,'m1_yoy','2026-11-16')

    def test_definition_and_missing_not_neutral(self):
        old=money();old.index=pd.date_range('2024-09-30',periods=6,freq='ME')
        with self.assertRaises(ValueError):money_momentum(old,'m1_yoy','2025-03-16')
        result=score_domestic(money(),None,part(),'2026-11-16')
        self.assertTrue(pd.isna(result.score));self.assertIn('policy_rate',result.detail['missing'])

    def test_current_month_and_stale_rejected(self):
        sample=money();sample.loc[pd.Timestamp('2026-11-30')]=[99,99]
        self.assertEqual(money_momentum(sample,'m1_yoy','2026-11-16')['score'],75)
        with self.assertRaises(ValueError):money_momentum(money(),'m1_yoy','2027-02-16')

    def test_pbc_table_and_tenor_switch(self):
        rows=parse_operation('<table><tr><td>期限</td><td>操作利率</td></tr><tr><td>隔夜</td><td>1.25%</td></tr></table>','2026-11-13','https://www.pbc.gov.cn/a')
        self.assertEqual(rows[0]['rate'],1.25)
        frame=pd.DataFrame([{'date':'2026-05-15','tenor':'7天','rate':1.5},{'date':'2026-10-20','tenor':'7天','rate':1.4},{'date':'2026-11-02','tenor':'隔夜','rate':1.25},rows[0]])
        result=policy_change(frame,'2026-11-16')
        self.assertAlmostEqual(result['score'],60)
        with self.assertRaises(ValueError):policy_change(frame[frame.date>'2026-05-15'],'2026-11-16')

    def test_reserve_count_once_and_future_not_used(self):
        data=pd.DataFrame([{'公布时间':'2026-01-01','生效时间':'2026-01-02','大型金融机构-调整幅度':-.5,'中小金融机构-调整幅度':-.5,'备注':''}, {'公布时间':'2026-07-01','生效时间':'2026-07-02','大型金融机构-调整幅度':-.5,'中小金融机构-调整幅度':-.5,'备注':''}])
        self.assertEqual(reserve_change(data,'2026-11-16')['score'],75)
        data.loc[1,'中小金融机构-调整幅度']=0
        with self.assertRaises(ValueError):reserve_change(data,'2026-11-16')

    def test_only_main_tool_changes_count_and_overnight_labels_normalize(self):
        frame=pd.DataFrame([
            {'date':'2026-05-15','tenor':'7天','rate':1.5},
            {'date':'2026-10-20','tenor':'7天','rate':1.4},
            {'date':'2026-08-01','tenor':'隔夜','rate':1.5},
            {'date':'2026-10-01','tenor':'隔夜','rate':1.25},
            {'date':'2026-11-02','tenor':'隔夜','rate':1.25},
            {'date':'2026-11-13','tenor':'1天','rate':1.20},
        ])
        self.assertAlmostEqual(policy_change(frame,'2026-11-16')['score'],65)
        only_old_tool = pd.concat([frame[frame.date < '2026-11-02'], pd.DataFrame([
            {'date':'2026-11-13','tenor':'7天','rate':1.35},
        ])], ignore_index=True)
        with self.assertRaisesRegex(ValueError,'主要政策工具'):
            policy_change(only_old_tool,'2026-11-16')

    def test_public_context_recomputes_scores(self):
        now=datetime(2026,11,16,18,tzinfo=TZ)
        self.assertEqual(validate_context(new_context(),now)['formula_version'],'touzi-macro-v2-liquidity')
        for mode in ['score','month','definition','source']:
            data=deepcopy(new_context());detail=data['macro']['rules']['domestic']['detail']
            if mode=='score':detail['parts']['m1']['score']=99
            elif mode=='month':detail['parts']['m1']['window'][0]['period']='2026-03'
            elif mode=='definition':detail['parts']['m1']['definition_version']='legacy'
            else:data['macro']['inputs']['money_m1']['source']='fake'
            data['snapshot_id']=snapshot_id(data)
            with self.assertRaises(ValueError):validate_context(data,now)

    def test_reserve_real_source_chinese_dates_and_invalid_dates(self):
        rows=pd.DataFrame([
            {'公布时间':'2025年05月07日','生效时间':'2025年05月15日','大型金融机构-调整幅度':-.5,'中小金融机构-调整幅度':-.5,'备注':''},
            {'公布时间':'2024年09月24日','生效时间':'2024年09月27日','大型金融机构-调整幅度':-.5,'中小金融机构-调整幅度':-.5,'备注':''},
        ])
        self.assertEqual(reserve_change(rows,'2026-12-20')['score'],50)
        self.assertEqual(reserve_change(rows,'2025-06-01')['score'],75)
        rows.loc[0,'生效时间']='2025年02月31日'
        with self.assertRaises(ValueError):reserve_change(rows,'2026-12-20')
        rows.loc[0,'生效时间']='next Thursday'
        with self.assertRaises(ValueError):reserve_change(rows,'2026-12-20')

if __name__=='__main__':unittest.main()
