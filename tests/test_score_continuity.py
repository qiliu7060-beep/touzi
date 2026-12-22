"""无新资料跨时钟边界续分；本轮来源健康与当前买卖资格独立核验。"""
from copy import deepcopy
from datetime import datetime
from tempfile import TemporaryDirectory
import unittest
import pandas as pd

from touzi.config import load_config
from touzi.data.domestic_liquidity import policy_raw_records, reserve_change
from touzi.data.financial import analyze_financials
from touzi.score_continuity import (empty_continuity, input_identity, public_basis,
    resolve_component, validate_continuity, validate_result_binding)
from touzi.screener import Screener
from touzi.signals.dividend import build_dividend_input
from touzi.signals.liquidity import continued_money_momentum, money_momentum
from tests.financial_fixtures import statement_tables


def now(day):
    return datetime.fromisoformat(day+'T18:00:00+08:00')


def state(key, component):
    result=empty_continuity();result['components'][key]=component;return result


class ContinuityTests(unittest.TestCase):
    def test_money_month_boundary_holds_but_new_rows_revisions_and_config_unlock(self):
        raw=pd.DataFrame({'m1_yoy':[0.,0.,0.,1.,1.,1.,5.], 'm2_yoy':[4.,4.,4.,5.,5.,5.,10.]},index=pd.date_range('2026-04-30',periods=7,freq='ME'))
        for name in ('m1','m2'):
            key='domestic_'+name;column=name+'_yoy'
            first=continued_money_momentum(raw,column,'2026-10-31',now=now('2026-10-31'))
            prior=state(key,first)
            fresh=money_momentum(raw,column,'2026-11-01')
            self.assertNotEqual(fresh['score'],first['result']['part']['score'])
            held=continued_money_momentum(raw,column,'2026-11-01',previous=prior,now=now('2026-11-01'))
            self.assertEqual(held['result'],first['result']);self.assertEqual(held['status'],'held')
            self.assertEqual(held['result']['part']['observation_date'],'2026-09-30')
            self.assertTrue(validate_result_binding(state(key,held),{'macro':{'rules':{'domestic':{'detail':{'parts':{name:held['result']['part']}}}}}}))
            with self.assertRaises(ValueError):continued_money_momentum(raw,column,'2027-02-01',previous=prior,now=now('2027-02-01'))
            with self.assertRaises(ValueError):continued_money_momentum(raw,column,'2026-11-01',previous=prior,now=now('2026-11-01'),source_ok=False)
            revised=raw.copy();revised.loc[pd.Timestamp('2026-09-30'),column]+=1
            changed=continued_money_momentum(revised,column,'2026-11-01',previous=prior,now=now('2026-11-01'))
            self.assertEqual(changed['status'],'recomputed')
            configured=continued_money_momentum(raw,column,'2026-11-01',previous=prior,now=now('2026-11-01'),config_version='money-momentum-v2')
            self.assertEqual(configured['status'],'recomputed')
            appended=raw.copy();appended.loc[pd.Timestamp('2026-11-30')]=[7.,11.]
            updated=continued_money_momentum(appended,column,'2026-12-01',previous=prior,now=now('2026-12-01'))
            self.assertEqual(updated['status'],'recomputed');self.assertEqual(updated['result']['part']['observation_date'],'2026-11-30')
            migrated=continued_money_momentum(appended,column,'2026-12-01',legacy={'as_of':'2026-10-31','part':first['result']['part']},now=now('2026-12-01'))
            self.assertEqual(migrated['status'],'bootstrap','新实际观测不能被旧时点评分复现掩盖')
            tampered=deepcopy(state(key,held));tampered['components'][key]['result']['part']['window'][0]['value']+=1
            with self.assertRaises(ValueError):validate_continuity(tampered)

    def test_raw_identity_ignores_fetch_but_keeps_revision_and_new_dates(self):
        rows=pd.DataFrame([{'date':'2026-04-30','value':10.,'fetched_at':'old'}])
        original=input_identity(rows)
        rows['fetched_at']='new';self.assertEqual(input_identity(rows),original)
        rows.loc[0,'value']=11.;self.assertNotEqual(input_identity(rows),original)
        rows.loc[0,'value']=10.;rows.loc[1]=['2026-05-01',10.,'new']
        self.assertNotEqual(input_identity(rows),original)

    def test_hold_config_reset_failure_and_public_projection(self):
        key='policy';raw={'event':'2026-01-01'}
        calculate=lambda day:{'score':70. if day<'2026-05-01' else 50.}
        first=resolve_component(key,raw,{},'clock-v1','2026-04-30',calculate,now=now('2026-04-30'))
        prior=state(key,first)
        held=resolve_component(key,raw,{},'clock-v1','2026-05-01',calculate,previous=prior,now=now('2026-05-01'))
        self.assertEqual(held['result']['score'],70);self.assertEqual(held['status'],'held')
        self.assertEqual(held['accepted_at'],first['accepted_at'])
        self.assertNotIn('result',public_basis(state(key,held))['components'][key])
        changed=resolve_component(key,raw,{'threshold':1},'clock-v1','2026-05-01',calculate,previous=prior,now=now('2026-05-01'))
        self.assertEqual(changed['result']['score'],50);self.assertEqual(changed['status'],'recomputed')
        with self.assertRaises(ValueError):resolve_component(key,raw,{},'clock-v1','2026-05-01',calculate,previous=prior,now=now('2026-05-01'),source_ok=False)
        malformed=deepcopy(prior);malformed['components'][key]['result']['score']=float('nan')
        with self.assertRaises(ValueError):validate_continuity(malformed)
        future=deepcopy(prior);future['components'][key]['accepted_at']='2026-05-02T18:00:00+08:00'
        with self.assertRaises(ValueError):resolve_component(key,{'new':'data'}, {},'clock-v1','2026-05-01',calculate,previous=future,now=now('2026-05-01'))
        self.assertTrue(validate_result_binding(empty_continuity(),{'macro':{}}))
        with self.assertRaises(ValueError):validate_result_binding(prior,{'policy':1})

    def test_pbc_crop_is_not_revision_and_covered_revision_is_detected(self):
        frame=pd.DataFrame([{'date':d,'tenor':'7天','rate':r} for d,r in [('2026-01-01',2.),('2026-04-01',1.5),('2026-04-30',1.5)]])
        records=policy_raw_records(frame)
        cropped=frame.iloc[1:].copy()
        self.assertEqual(policy_raw_records(cropped,records),records)
        cropped.loc[1,'rate']=1.4
        self.assertNotEqual(policy_raw_records(cropped,records),records)

    def test_reserve_six_month_expiry_holds_original_derived_part(self):
        raw=pd.DataFrame([{'公布时间':'2025-01-01','生效时间':'2025-01-02','大型金融机构-调整幅度':-.5,'中小金融机构-调整幅度':-.5,'备注':''},
                          {'公布时间':'2025-10-31','生效时间':'2025-11-01','大型金融机构-调整幅度':-.5,'中小金融机构-调整幅度':-.5,'备注':''}])
        calc=lambda day:{'part':reserve_change(raw,day)}
        first=resolve_component('domestic_reserve_ratio',raw,{},'reserve-v1','2026-04-30',calc,now=now('2026-04-30'))
        self.assertEqual(first['result']['part']['score'],75)
        self.assertEqual(calc('2026-05-02')['part']['score'],50)
        held=resolve_component('domestic_reserve_ratio',raw,{},'reserve-v1','2026-05-02',calc,previous=state('domestic_reserve_ratio',first),now=now('2026-05-02'))
        self.assertEqual(held['result']['part']['score'],75)

    def test_dividend_january_and_twelve_month_expiry_keep_stats_not_price(self):
        raw=pd.DataFrame({'ex_date':pd.to_datetime(['2024-12-31','2025-04-30']), 'dps':[1.,1.]})
        def calc(day):
            data=build_dividend_input('000001','fixture',raw,None,as_of=day)
            return {k:data[k] for k in ('dps_ttm','consecutive_years','dividend_count_detail')}
        first=resolve_component('dividend_statistics',raw,{},'div-v1','2025-12-31',calc,now=now('2025-12-31'))
        prior=state('dividend_statistics',first)
        held=resolve_component('dividend_statistics',raw,{},'div-v1','2026-05-01',calc,previous=prior,now=now('2026-05-01'))
        self.assertEqual(held['result'],first['result']);self.assertNotEqual(calc('2026-05-01'),held['result'])
        a=build_dividend_input('000001','fixture',raw,10.,as_of='2026-05-01',statistics=held['result'])
        b=build_dividend_input('000001','fixture',raw,20.,as_of='2026-05-01',statistics=held['result'])
        self.assertEqual(a['dividend_yield'],2*b['dividend_yield'])

    def test_financial_window_does_not_relabel_source_health(self):
        tables=statement_tables(fetched='2026-05-01T17:00:00+08:00')
        for key in ('lrb','llb'):tables[key]['report_date']=[f'{year}-12-31' for year in range(2020,2025)]
        tables['fzb']['report_date']='2024-12-31'
        current=analyze_financials(tables,'食品饮料',as_of=now('2026-05-01'))
        frozen=analyze_financials(tables,'食品饮料',as_of=now('2026-05-01'),scoring_as_of='2026-04-30')
        self.assertEqual(current['window']['end_year'],2025)
        self.assertEqual(current['metrics']['debt_equity']['status'],'stale')
        self.assertEqual(frozen['window']['end_year'],2024)
        self.assertEqual(frozen['metrics']['debt_equity']['status'],'ok')
        for frame in tables.values():frame['fetched_at']='2026-04-20T17:00:00+08:00'
        stale=analyze_financials(tables,'食品饮料',as_of=now('2026-05-01'),scoring_as_of='2026-04-30')
        self.assertEqual(stale['metrics']['debt_equity']['status'],'stale')

    def test_score_one_frozen_window_current_gate_new_price_and_new_policy(self):
        with TemporaryDirectory() as folder:
            cfg=load_config();cfg.general['cache_dir']=folder;cfg.general['proxy']='';cfg.realtime['enabled']=True
            screener=Screener(cfg);screener.capture_live_inputs=False
            screener._cs_percentile=lambda *args,**kwargs:float('nan');screener._ind_percentile=lambda *args,**kwargs:float('nan')
            screener._bond=2.;screener._div_summary={}
            screener._policy_table=pd.DataFrame([{'industry':'食品饮料','score':80.,'note':'fixture'}])
            screener._events=pd.DataFrame([{'date':pd.Timestamp('2025-12-01'),'industry':'食品饮料','impact':.5,'title':'fixture'}])
            tables=statement_tables(fetched='2026-04-30T17:00:00+08:00')
            for key in ('lrb','llb'):tables[key]['report_date']=[f'{year}-12-31' for year in range(2020,2025)]
            tables['fzb']['report_date']='2024-12-31'
            dividends=pd.DataFrame({'ex_date':pd.to_datetime(['2025-04-30','2026-05-02']), 'dps':[1.,2.]})
            raw={'div':dividends,'div_source':{'source_status':'ok'},'statements':tables,'fin':None}
            meta={'code':'000001','name':'fixture','industry':'食品饮料','price':10.,'pe_ttm':8.,'pb':1.}
            first=screener.score_one(meta,raw,as_of='2026-04-30',continuity_now=now('2026-04-30'))
            for frame in tables.values():frame['fetched_at']='2026-05-03T17:00:00+08:00'
            held=screener.score_one(meta,raw,as_of='2026-05-03',previous_continuity=first.continuity,continuity_now=now('2026-05-03'))
            self.assertEqual(first.parts['policy'].score,held.parts['policy'].score)
            self.assertEqual(first.parts['quality'].score,held.parts['quality'].score)
            self.assertEqual(first.dividend_yield,held.dividend_yield,'未来已知除息事件生效不伪装为新资料')
            self.assertEqual(held.parts['quality'].detail['financial_analysis']['metrics']['debt_equity']['status'],'stale')
            self.assertEqual(held.parts['quality'].detail['financial_analysis']['quality']['scoring_window']['end_year'],2024)
            public={'price':held.price,'dy':held.dividend_yield,'policy':held.parts['policy'].score,'quality':held.parts['quality'].score,
                    'valuation_detail':held.parts['valuation'].detail,'financial_analysis':held.parts['quality'].detail['financial_analysis']}
            self.assertTrue(validate_result_binding(held.continuity,public))
            tampered=deepcopy(public);tampered['valuation_detail']['dividend_statistics']['dps_ttm']+=1
            with self.assertRaises(ValueError):validate_result_binding(held.continuity,tampered)
            tampered=deepcopy(public);tampered['financial_analysis']['quality']['scoring_window']['end_year']=2025
            with self.assertRaises(ValueError):validate_result_binding(held.continuity,tampered)
            expensive=screener.score_one({**meta,'price':20.},raw,as_of='2026-05-03',previous_continuity=held.continuity,continuity_now=now('2026-05-03'))
            self.assertEqual(held.dividend_yield,expensive.dividend_yield*2)
            failed={**raw,'div_source':{'source_status':'failed'}}
            with self.assertRaises(ValueError):screener.score_one(meta,failed,as_of='2026-05-03',previous_continuity=held.continuity,continuity_now=now('2026-05-03'))
            screener._events.loc[1]=[pd.Timestamp('2026-05-01'),'食品饮料',.7,'new event']
            newer=screener.score_one(meta,raw,as_of='2026-05-03',legacy={'as_of':'2026-04-30','entry':{'policy':first.parts['policy'].score,'industry':'食品饮料'}},continuity_now=now('2026-05-03'))
            self.assertEqual(newer.continuity['components']['policy']['status'],'bootstrap')


if __name__=='__main__':unittest.main()
