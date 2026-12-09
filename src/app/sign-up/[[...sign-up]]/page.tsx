import { SignUp } from '@clerk/nextjs'
import { ForgeAuthPage, forgeAuthAppearance } from '@/components/auth/ForgeAuthPage'

export default function Page() {
  return (
    <ForgeAuthPage>
      <SignUp appearance={forgeAuthAppearance} />
    </ForgeAuthPage>
  )
}
