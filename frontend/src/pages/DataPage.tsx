import { useSearchParams } from 'react-router-dom'
import { BarChart3 } from 'lucide-react'
import DataPanel from '../components/DataPanel'
import { PageTitle } from '../components/ui'

export default function DataPage() {
  const [params] = useSearchParams()
  const batchId = params.get('batch')
  return (
    <div className="page">
      <PageTitle
        eyebrow="Data lab"
        title="Compare, correlate, conclude."
        subtitle="Every ball keeps its launch speed, launch angle, spin and timing. Compare the balls inside one batch, then open the graph builder to relate any two values across one batch or every batch you have processed."
        actions={
          <div className="title-badge">
            <BarChart3 size={17} />
            <span>
              <small>Tip</small>
              <strong>Click a point or row to pin a ball</strong>
            </span>
          </div>
        }
      />
      <DataPanel initialBatchId={batchId} />
    </div>
  )
}
