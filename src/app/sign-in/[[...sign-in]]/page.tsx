import { SignIn } from '@clerk/nextjs'
import { ForgeAuthPage, forgeAuthAppearance } from '@/components/auth/ForgeAuthPage'

export default function Page() {
  return (
    <ForgeAuthPage>
      <SignIn appearance={forgeAuthAppearance} />
    </ForgeAuthPage>
  )
}
