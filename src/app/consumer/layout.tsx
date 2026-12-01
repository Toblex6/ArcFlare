// src/app/consumer/layout.tsx
import FlowAssistantWidget from '@/src/components/FlowAssistantWidget';
import { isFeatureEnabled } from '@/lib/config/publicFeatures';

export default function ConsumerLayout({ children }: { children: React.ReactNode }) {
    return (
        <>
            {children}
            {isFeatureEnabled('assistant') && <FlowAssistantWidget />}
        </>
    );
}
